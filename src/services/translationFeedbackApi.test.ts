import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POST, OPTIONS } from '../../api/translation-feedback';

// A browser Request drops `origin` (a forbidden header), so the handler gets a stand-in.
const req = (body: unknown, origin = 'capacitor://localhost', ip = '203.0.113.1') =>
  ({ headers: new Headers({ origin, 'x-real-ip': ip }), json: async () => body }) as unknown as Request;
const good = { language: 'de', keys: ['common:send.title'], text: 'Hallo <!channel>', suggestion: 'Hi' };

describe('translation feedback endpoint', () => {
  // The limits live in the module, so each test starts more than an hour after the last.
  let clock = Date.now();
  beforeEach(() => {
    clock += 2 * 3_600_000;
    vi.useFakeTimers({ now: clock, toFake: ['Date'] });
    process.env.TRANSLATION_FEEDBACK_SLACK_WEBHOOK_URL = 'https://hooks.example/test';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
  });

  afterEach(() => {
    clock = Date.now();
    vi.useRealTimers();
  });

  const slackPosts = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
  const post = async (n: number | string, ip?: string) =>
    (await POST(req({ ...good, suggestion: `Hi ${n}` }, undefined, ip))).status;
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

  it('names the app version and commit, and takes feedback without a usable one', async () => {
    await POST(req({ ...good, version: '1.5.1', platform: 'ios', commit: '0a450f7ab63768855a4ce8fc6c2e889673f16623' }));
    expect(slackText()).toContain('\nApp version: 1.5.1 (ios), glow-web 0a450f7\n');
    const slackLast = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.slice(-1)[0][1].body as string;
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    await POST(req({ ...good, version: '1.5.1', platform: 'web', commit: 'main\n*fake*' }));
    expect(slackLast()).toContain('App version: 1.5.1 (web)\\n');
    for (const extra of [{}, { version: 'x\n*fake*', platform: 'ios' }, { version: '1.5.1', platform: 'fridge' }]) {
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      expect((await POST(req({ ...good, ...extra }))).status).toBe(204);
      expect(slackLast()).not.toContain('App version');
    }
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

  it('stops one sender after three in a minute, and lets others through', async () => {
    for (let i = 0; i < 3; i++) expect(await post(i)).toBe(204);
    expect(await post(3)).toBe(429);
    expect(await post(3, '203.0.113.2')).toBe(204);
    expect(slackPosts()).toBe(4);
    vi.setSystemTime(clock + 60_000);
    expect(await post(4)).toBe(204);
  });

  it('stops everyone after ten in a minute', async () => {
    for (let i = 0; i < 10; i++) expect(await post(i, `203.0.113.${i}`)).toBe(204);
    expect(await post(10, '203.0.113.99')).toBe(429);
  });

  it('posts a repeated message once, whoever repeats it', async () => {
    expect(await post('same')).toBe(204);
    expect(await post('same')).toBe(204);
    expect(await post('same', '203.0.113.2')).toBe(204);
    expect(slackPosts()).toBe(1);
  });

  it('counts only what reached Slack', async () => {
    for (let i = 0; i < 20; i++) expect((await POST(req({ ...good, language: 'xx' }))).status).toBe(400);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('down', { status: 500 })),
    );
    for (let i = 0; i < 5; i++) expect(await post('retry')).toBe(502);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
    expect(await post('retry')).toBe(204);
    expect(slackPosts()).toBe(1);
  });
});
