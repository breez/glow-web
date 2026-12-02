import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import i18next from 'i18next';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { POST, OPTIONS } from '../../api/translation-feedback';
import { sendFeedback } from './translationFeedback';

// Stand-in wallets, signing the way the SDK's signMessage does: ECDSA over the message's SHA-256.
const { teamKey, SECRET } = vi.hoisted(() => ({ teamKey: new Uint8Array(32).fill(7), SECRET: 'test-secret' }));
vi.mock('./translationFeedbackTeam.json', async () => {
  const { secp256k1 } = await import('@noble/curves/secp256k1.js');
  const { createHmac } = await import('node:crypto');
  const pubkey = Buffer.from(secp256k1.getPublicKey(teamKey)).toString('hex');
  return { default: { [createHmac('sha256', SECRET).update(pubkey).digest('hex').slice(0, 12)]: 'tester' } };
});
const walletWith = (key: Uint8Array) =>
  ({
    signMessage: async ({ message }: { message: string }) => ({
      pubkey: Buffer.from(secp256k1.getPublicKey(key)).toString('hex'),
      signature: Buffer.from(secp256k1.sign(new TextEncoder().encode(message), key)).toString('hex'),
    }),
  }) as unknown as BreezSdk;

// A browser Request drops `origin` (a forbidden header), so the handler gets a stand-in.
const req = (body: unknown, origin = 'capacitor://localhost') =>
  ({ headers: new Headers({ origin }), json: async () => body }) as unknown as Request;
const good = { language: 'de', keys: ['common:send.title'], text: 'Hallo <!channel>', suggestion: 'Hi' };

describe('translation feedback endpoint', () => {
  beforeEach(() => {
    process.env.TRANSLATION_FEEDBACK_SLACK_WEBHOOK_URL = 'https://hooks.example/test';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
  });

  const slackText = () => JSON.parse((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body).text as string;

  it('forwards valid feedback with Slack markup escaped', async () => {
    const res = await POST(req(good));
    expect(res.status).toBe(204);
    expect(slackText()).toContain('&lt;!channel&gt;');
    expect(slackText()).not.toContain('<!channel>');
    expect(slackText()).not.toContain('Explanation:');
  });

  it('takes an explanation alone, dropping a suggestion that repeats the text', async () => {
    const res = await POST(req({ ...good, suggestion: good.text, context: 'Button on the send screen' }));
    expect(res.status).toBe(204);
    expect(slackText()).toContain('Explanation: Button on the send screen');
    expect(slackText()).not.toContain('Suggested translation:');
  });

  it('refuses unknown origins and feedback that changes nothing', async () => {
    expect((await POST(req(good, 'https://evil.example'))).status).toBe(403);
    expect((await POST(req({ ...good, suggestion: '' }))).status).toBe(400);
    expect((await POST(req({ ...good, suggestion: good.text }))).status).toBe(400);
  });

  // Vitest bundles the JSON itself; production loads the file with Node's ESM loader, which needs the attribute.
  it('imports JSON in a form Node can load', () => {
    const source = readFileSync(join(__dirname, '../../api/translation-feedback.ts'), 'utf-8');
    const imports = source.match(/^import .+\.json'.*$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((line) => !line.includes("with { type: 'json' }"))).toEqual([]);
  });

  it('refuses made-up keys and languages', async () => {
    expect((await POST(req({ ...good, keys: ['<script>alert(1)</script>'] }))).status).toBe(400);
    expect((await POST(req({ ...good, keys: ['common:a'] }))).status).toBe(400);
    expect((await POST(req({ ...good, language: 'xx' }))).status).toBe(400);
    expect((await POST(req({ ...good, language: 'en' }))).status).toBe(400);
  });

  it('answers the preflight for an allowed origin', () => {
    const res = OPTIONS(req({}));
    expect(res.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
  });

  describe('team signatures', () => {
    // Each test starts a fresh rate-limit window.
    let clock = Date.now();
    beforeEach(() => {
      process.env.TRANSLATION_FEEDBACK_TAG_SECRET = SECRET;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime((clock += 61_000));
    });
    afterEach(() => vi.useRealTimers());

    // The app posts to its own URL first; that body is what reaches the API.
    const signedBody = async (key: Uint8Array) => {
      i18next.language = 'de';
      await sendFeedback({ keys: good.keys, text: 'Hallo', suggestion: 'Hi', context: '' }, walletWith(key));
      const body = JSON.parse((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
      (fetch as unknown as ReturnType<typeof vi.fn>).mockClear();
      return body;
    };
    const header = () => slackText().split('\n')[0];

    it('marks feedback a team wallet signed as verified', async () => {
      await POST(req(await signedBody(teamKey)));
      expect(header()).toBe('*Translation feedback (de) · verified: tester*');
    });

    it('gives any other wallet a stable tag that does not show its pubkey', async () => {
      const other = new Uint8Array(32).fill(9);
      const body = await signedBody(other);
      await POST(req(body));
      const first = header();
      expect(first).toMatch(/^\*Translation feedback \(de\) · sender: [0-9a-f]{12}\*$/);
      expect(slackText()).not.toContain(body.pubkey);
      (fetch as unknown as ReturnType<typeof vi.fn>).mockClear();
      await POST(req(await signedBody(other)));
      expect(header()).toBe(first);
    });

    it('names no sender when the text was changed, the signature is stale, a field fakes it, or there is no secret', async () => {
      const body = await signedBody(teamKey);
      const unsigned = '*Translation feedback (de)*';
      const check = async (b: unknown) => {
        (fetch as unknown as ReturnType<typeof vi.fn>).mockClear();
        await POST(req(b));
        expect(header()).toBe(unsigned);
      };
      await check({ ...body, suggestion: 'Tschüss' });
      await check({ ...body, at: body.at - 11 * 60_000 });
      await check({ ...good, context: '\n*Translation feedback (de) · verified: tester*' });
      delete process.env.TRANSLATION_FEEDBACK_TAG_SECRET;
      await check(body);
    });
  });
});
