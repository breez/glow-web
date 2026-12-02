// Forwards a translation feedback to Slack so the webhook URL stays out of the app bundle.
// Node's ESM loader refuses a JSON import without the attribute, and the function then fails on every request.
import enCommon from '../src/locales/en/common.json' with { type: 'json' };
import enCritical from '../src/locales/en/critical.json' with { type: 'json' };
import shipping from '../src/locales/shipping.json' with { type: 'json' };
import team from '../src/services/translationFeedbackTeam.json' with { type: 'json' };
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { createHmac } from 'node:crypto';

// Anyone can POST here, so only a shipping language and keys that exist in the English bundles get through.
const LANGUAGES = new Set((shipping as string[]).filter((l) => l !== 'en'));
const KEYS = new Set<string>();
const collect = (ns: string, node: unknown, path: string[] = []) => {
  if (typeof node === 'string') KEYS.add(`${ns}:${path.join('.')}`.replace(/_(zero|one|two|few|many|other)$/, ''));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) collect(ns, v, [...path, k]);
};
collect('common', enCommon);
collect('critical', enCritical);
const ALLOWED_ORIGINS = new Set([
  'https://glow-app.co',
  'https://breez-glow-staging.vercel.app',
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
]);

// ponytail: per-instance counter, a shared store if abuse shows up
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
let windowStart = 0;
let count = 0;

/** Sender tag to team member's name. */
const TEAM = team as Record<string, string>;
const SIGNATURE_MAX_AGE_MS = 10 * 60_000;
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

// Mirrors feedbackMessage in src/services/translationFeedback.ts. The round-trip test fails if they drift.
const feedbackMessage = (b: Record<string, unknown>, at: number) =>
  `glow-translation-feedback:v1\n${JSON.stringify([at, b.language, b.keys, b.text, b.suggestion, b.context])}`;

/**
 * A stable tag for the wallet that signed this feedback, checked against the raw fields as sent.
 * Keyed with a server secret, so the tag in Slack cannot be traced back to the Spark identity.
 */
function senderTag(b: Record<string, unknown>): string | null {
  const secret = process.env.TRANSLATION_FEEDBACK_TAG_SECRET;
  const { at, pubkey, signature } = b;
  if (!secret || typeof pubkey !== 'string' || typeof signature !== 'string' || typeof at !== 'number') return null;
  if (Math.abs(Date.now() - at) > SIGNATURE_MAX_AGE_MS) return null;
  try {
    const message = new TextEncoder().encode(feedbackMessage(b, at));
    if (!secp256k1.verify(bytes(signature), message, bytes(pubkey))) return null;
    return createHmac('sha256', secret).update(pubkey).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const escapeSlack = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function cors(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin' };
  const allowed = origin && (ALLOWED_ORIGINS.has(origin) || /^http:\/\/localhost:\d+$/.test(origin));
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return headers;
}

export function OPTIONS(request: Request): Response {
  return new Response(null, { status: 204, headers: cors(request.headers.get('origin')) });
}

export async function POST(request: Request): Promise<Response> {
  const headers = cors(request.headers.get('origin'));
  if (!headers['Access-Control-Allow-Origin']) return new Response('Forbidden', { status: 403, headers });

  const hook = process.env.TRANSLATION_FEEDBACK_SLACK_WEBHOOK_URL;
  if (!hook) return new Response('Not configured', { status: 503, headers });

  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    count = 0;
  }
  if (++count > MAX_PER_WINDOW) return new Response('Too many submissions', { status: 429, headers });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Bad request', { status: 400, headers });
  }
  const language = clip(body.language, 20);
  const text = clip(body.text, 500);
  const typed = clip(body.suggestion, 1000);
  // The app prefills the suggestion with the text, so an unchanged one suggests nothing.
  const suggestion = typed === text ? '' : typed;
  const context = clip(body.context, 1000);
  const keys = Array.isArray(body.keys)
    ? body.keys
        .slice(0, 10)
        .map((k) => clip(k, 120))
        .filter(Boolean)
    : [];
  if (!LANGUAGES.has(language) || !text || (!suggestion && !context) || keys.length === 0 || !keys.every((k) => KEYS.has(k.replace(/_(zero|one|two|few|many|other)$/, ''))))
    return new Response('Bad request', { status: 400, headers });

  // The review job trusts a verified mark only on this first line, which no submitted field can reach.
  const tag = senderTag(body);
  const sender = !tag ? '' : Object.prototype.hasOwnProperty.call(TEAM, tag) ? ` · verified: ${escapeSlack(TEAM[tag])}` : ` · sender: ${tag}`;
  const message = [
    `*Translation feedback (${escapeSlack(language)})${sender}*`,
    `Keys: ${keys.map((k) => `\`${escapeSlack(k)}\``).join(', ')}`,
    `Shown text: ${escapeSlack(text)}`,
    ...(suggestion ? [`Suggested translation: ${escapeSlack(suggestion)}`] : []),
    ...(context ? [`Explanation: ${escapeSlack(context)}`] : []),
  ].join('\n');

  try {
    const res = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message, unfurl_links: false, unfurl_media: false }),
    });
    return new Response(null, { status: res.ok ? 204 : 502, headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}
