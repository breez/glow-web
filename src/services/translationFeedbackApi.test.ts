import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { POST, OPTIONS } from '../../api/translation-feedback';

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
});
