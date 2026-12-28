/** Self-check for the feedback review's first gate: `npm run translate:test`. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fitsApp } from './feedback-check.mjs';

const root = mkdtempSync(join(tmpdir(), 'feedback-check-'));
const locale = (lang, common) => {
  mkdirSync(join(root, lang));
  writeFileSync(join(root, lang, 'common.json'), JSON.stringify(common));
};
locale('en', { a: { copy: 'Copy', done: 'Done', only: '{{x}}', fresh: 'New here' } });
locale('de', { a: { copy: 'Kopieren', done: 'Fertig', only: '{{x}}', fee: 'Gebühr & {{amount}} (ca.)', left_one: 'Noch {{count}} Tag', left_other: 'Noch {{count}} Tage' } });

const post = (keys, shown, lang = 'de', extra = 'Explanation: x') =>
  [`*Translation feedback (${lang})*`, `Keys: ${keys.map((k) => `\`common:${k}\``).join(', ')}`, `Shown text: ${shown}`, extra].join('\n');

test('accepts the text a key shows in that language', () => {
  assert.equal(fitsApp(post(['a.copy'], 'Kopieren'), root), true);
  assert.equal(fitsApp(post(['a.done', 'a.copy'], 'Kopieren'), root), true);
  assert.equal(fitsApp(post(['a.fee'], 'Gebühr &amp; ₿2 297 (ca.)'), root), true);
  assert.equal(fitsApp(post(['a.left_other'], 'Noch 3 Tage'), root), true);
  assert.equal(fitsApp(post(['a.left'], 'Noch 1 Tag'), root), true);
  const versioned = post(['a.copy'], 'Kopieren').replace('\nShown', '\nApp version: 1.5.1 (ios), glow-web 0a450f7\nShown');
  assert.equal(fitsApp(versioned, root), true);
});

test('accepts English only where the language has no wording of its own', () => {
  assert.equal(fitsApp(post(['a.fresh'], 'New here'), root), true);
  assert.equal(fitsApp(post(['a.copy'], 'Copy'), root), false);
});

test('refuses text that none of the keys show', () => {
  assert.equal(fitsApp(post(['a.done', 'a.copy'], 'Zurück'), root), false);
  assert.equal(fitsApp(post(['a.only'], 'anything'), root), false);
  assert.equal(fitsApp(post(['a.copy'], 'Zurück', 'de', 'Explanation: x\nShown text: Kopieren'), root), false);
  assert.equal(fitsApp(post(['__proto__.x', 'a'], 'Kopieren'), root), false);
  assert.equal(fitsApp(post(['a.copy'], 'Kopieren', '../de'), root), false);
  assert.equal(fitsApp('hello', root), false);
});
