import i18next from 'i18next';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';

const MAX_RECORDED = 3000;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Rendered (post-interpolation) text to the keys that produced it. */
const rendered = new Map<string, Set<string>>();

/**
 * Remembers which key produced each string the app renders, so a long-press
 * on text on screen can be traced back to its key. Several keys can render
 * the same string, so a lookup returns all of them.
 */
export const keyRecorder = {
  type: 'postProcessor' as const,
  name: 'recordKey',
  process(
    value: string,
    _key: string | string[],
    options: { i18nResolved?: { usedKey?: string; usedNS?: string } },
  ): string {
    const resolved = options.i18nResolved;
    if (typeof value !== 'string' || !resolved?.usedKey || i18next.language === 'en') return value;
    const text = norm(value);
    if (!text) return value;
    let keys = rendered.get(text);
    if (!keys) {
      if (rendered.size >= MAX_RECORDED) rendered.delete(rendered.keys().next().value as string);
      keys = new Set();
      rendered.set(text, keys);
    }
    keys.add(`${resolved.usedNS ?? 'common'}:${resolved.usedKey}`);
    return value;
  },
};

export function keysForText(text: string): string[] {
  return [...(rendered.get(norm(text)) ?? [])];
}

/** Text a translated string has on screen at a point, with the keys behind it. */
export function findTranslatedText(el: Element | null): { text: string; keys: string[] } | null {
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent)
      .join('');
    for (const text of [own, el.textContent ?? '']) {
      const keys = keysForText(text);
      if (keys.length) return { text: norm(text), keys };
    }
  }
  return null;
}

/** Where feedback is posted. Needs an absolute URL because the native apps load from their own origin. */
const FEEDBACK_URL = import.meta.env.VITE_TRANSLATION_FEEDBACK_URL || 'https://glow-app.co/api/translation-feedback';

type Feedback = { language: string; keys: string[]; text: string; suggestion: string; context: string };

/** What the wallet signs. The prefix keeps it from meaning anything else under the identity key. Mirrored in the API. */
export const feedbackMessage = (f: Feedback, at: number) =>
  `glow-translation-feedback:v1\n${JSON.stringify([at, f.language, f.keys, f.text, f.suggestion, f.context])}`;

// Lets the review tell senders apart. The server keeps the pubkey: Slack only sees a tag it cannot be traced back from.
async function signature(sdk: BreezSdk | undefined, f: Feedback) {
  if (!sdk) return {};
  try {
    const at = Date.now();
    const { pubkey, signature } = await sdk.signMessage({ message: feedbackMessage(f, at), compact: true });
    return { at, pubkey, signature };
  } catch {
    return {};
  }
}

/** Posts feedback to the server. Resolves false on any failure. */
export async function sendFeedback(
  r: { keys: string[]; text: string; suggestion: string; context: string },
  sdk?: BreezSdk,
): Promise<boolean> {
  try {
    const f = { language: i18next.language, keys: r.keys, text: r.text, suggestion: r.suggestion.trim(), context: r.context.trim() };
    const res = await fetch(FEEDBACK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...f, ...(await signature(sdk, f)) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
