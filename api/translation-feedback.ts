// Forwards a translation feedback to Slack so the webhook URL stays out of the app bundle.
// Node's ESM loader refuses a JSON import without the attribute, and the function then fails on every request.
import enCommon from '../src/locales/en/common.json' with { type: 'json' };
import enCritical from '../src/locales/en/critical.json' with { type: 'json' };
import shipping from '../src/locales/shipping.json' with { type: 'json' };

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

// Counted in memory, per server instance: a shared store or a firewall rule would make these exact.
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_PER_MINUTE = 10;
const MAX_PER_SENDER_PER_MINUTE = 3;
/** What went to Slack in the last hour, oldest first. */
let forwarded: { at: number; sender: string; message: string }[] = [];

// Vercel sets this header itself and drops one the caller sends.
const senderOf = (request: Request) => request.headers.get('x-real-ip') ?? 'unknown';

function overLimit(sender: string, now: number): boolean {
  const lastMinute = forwarded.filter((f) => now - f.at < MINUTE_MS);
  return (
    lastMinute.length >= MAX_PER_MINUTE ||
    lastMinute.filter((f) => f.sender === sender).length >= MAX_PER_SENDER_PER_MINUTE
  );
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const PLATFORMS = new Set(['ios', 'android', 'web']);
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
  // Installed apps from before these fields send none, and their feedback still counts.
  const version = clip(body.version, 20);
  const platform = clip(body.platform, 10);
  const commit = clip(body.commit, 40);
  const build = /^[0-9a-f]{40}$/.test(commit) ? `, glow-web ${commit.slice(0, 7)}` : '';
  const app = /^\d[\w.+-]*$/.test(version) && PLATFORMS.has(platform) ? `${version} (${platform})${build}` : '';
  const keys = Array.isArray(body.keys)
    ? body.keys
        .slice(0, 10)
        .map((k) => clip(k, 120))
        .filter(Boolean)
    : [];
  if (!LANGUAGES.has(language) || !text || (!suggestion && !context) || keys.length === 0 || !keys.every((k) => KEYS.has(k.replace(/_(zero|one|two|few|many|other)$/, ''))))
    return new Response('Bad request', { status: 400, headers });

  const message = [
    `*Translation feedback (${escapeSlack(language)})*`,
    `Keys: ${keys.map((k) => `\`${escapeSlack(k)}\``).join(', ')}`,
    ...(app ? [`App version: ${app}`] : []),
    `Shown text: ${escapeSlack(text)}`,
    ...(suggestion ? [`Suggested translation: ${escapeSlack(suggestion)}`] : []),
    ...(context ? [`Explanation: ${escapeSlack(context)}`] : []),
  ].join('\n');

  const now = Date.now();
  const sender = senderOf(request);
  forwarded = forwarded.filter((f) => now - f.at < HOUR_MS);
  // Already in the channel, so the sender has nothing to retry.
  if (forwarded.some((f) => f.message === message)) return new Response(null, { status: 204, headers });
  if (overLimit(sender, now)) return new Response('Too many submissions', { status: 429, headers });
  // Counted before the request goes out, so parallel posts cannot slip past the limit.
  const entry = { at: now, sender, message };
  forwarded.push(entry);
  const undo = () => {
    forwarded = forwarded.filter((f) => f !== entry);
  };

  try {
    const res = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message, unfurl_links: false, unfurl_media: false }),
    });
    if (!res.ok) undo();
    return new Response(null, { status: res.ok ? 204 : 502, headers });
  } catch {
    undo();
    return new Response(null, { status: 502, headers });
  }
}
