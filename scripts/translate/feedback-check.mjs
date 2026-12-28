/**
 * Whether app feedback could have come from the app: the text it says was on screen
 * has to be what one of its keys renders in its language. The app always sends such a
 * pair, so anything else was posted by hand or by a build with older wording.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCALES = join(dirname(fileURLToPath(import.meta.url)), '../../src/locales');
const PLURAL = /_(zero|one|two|few|many|other)$/;
const MAX_TEXT = 500; // the endpoint cuts the text here

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Slack returns these three escaped.
const unescapeSlack = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Every wording a key has, plural forms included. */
function wordings(root, lang, key) {
  const [ns, path] = key.split(':');
  if (!/^[A-Za-z-]+$/.test(lang) || !/^(common|critical)$/.test(ns) || !path) return [];
  const file = join(root, lang, `${ns}.json`);
  if (!existsSync(file)) return [];
  const parts = path.replace(PLURAL, '').split('.');
  const last = parts.pop();
  const node = parts.reduce((n, p) => (n && Object.hasOwn(n, p) ? n[p] : undefined), JSON.parse(readFileSync(file, 'utf8')));
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node)
    .filter(([k, v]) => typeof v === 'string' && k.replace(PLURAL, '') === last)
    .map(([, v]) => v);
}

function renders(wording, shown) {
  const parts = norm(wording).split(/\{\{[^}]*\}\}/);
  // A wording that is only a placeholder would match anything.
  if (!parts.join('').trim()) return false;
  if (shown.length >= MAX_TEXT) return shown.startsWith(parts[0].slice(0, MAX_TEXT));
  return new RegExp(`^${parts.map(escapeRegExp).join('.+?')}$`, 'u').test(shown);
}

export function fitsApp(message, root = LOCALES) {
  const text = unescapeSlack(message);
  const lang = text.match(/^\*?Translation feedback \(([^)]+)\)/)?.[1];
  const shown = norm(text.match(/^Shown text: (.*)$/m)?.[1] ?? '');
  const keys = [...(text.match(/^Keys: (.*)$/m)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  if (!lang || !shown || keys.length === 0) return false;
  return keys.some((key) => {
    const own = wordings(root, lang, key);
    // A key with no translation yet shows its English.
    return (own.length ? own : wordings(root, 'en', key)).some((w) => renders(w, shown));
  });
}
