import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import pkg from './package.json' with { type: 'json' }
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import i18next from 'i18next';
import shipping from './src/locales/shipping.json' with { type: 'json' };
import roster from './src/locales/languages.json' with { type: 'json' };
import { renderSupportPage } from './src/supportPage/render';

// https://vitejs.dev/config/
// A locally-run Spark cluster is reached over plain http on localhost, which
// the shipped `connect-src 'self' https: wss:` refuses. Widening it only in the
// dev server keeps the production policy (index.html + vercel.json) untouched.
const allowLocalClusterCsp = () => ({
  name: 'allow-local-cluster-csp',
  apply: 'serve' as const,
  transformIndexHtml: (html: string) =>
    html.replace(
      /(<meta http-equiv="Content-Security-Policy"[^>]*connect-src )([^;]*)/,
      '$1$2 http://localhost:* http://127.0.0.1:*',
    ),
});

// The commit this bundle is built from. In glow-app that is the submodule's commit.
const commit = () => {
  if (process.env.VERCEL_GIT_COMMIT_SHA) return process.env.VERCEL_GIT_COMMIT_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

// One support page per shipping language: support.html in English (the URL
// the store listings point at) and support.<lang>.html for the rest.
// ponytail: build only, so `npm run dev` has no support page.
const supportPages = () => ({
  name: 'support-pages',
  apply: 'build' as const,
  async generateBundle(this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => void }) {
    const template = readFileSync('src/supportPage/support.html', 'utf8');
    const bundle = (lang: string) => ({
      common: JSON.parse(readFileSync(`src/locales/${lang}/common.json`, 'utf8')),
      critical: JSON.parse(readFileSync(`src/locales/${lang}/critical.json`, 'utf8')),
    });
    for (const lang of shipping) {
      const i18n = i18next.createInstance();
      await i18n.init({
        lng: lang,
        fallbackLng: 'en',
        ns: ['common', 'critical'],
        defaultNS: 'common',
        resources: { en: bundle('en'), [lang]: bundle(lang) },
        interpolation: { escapeValue: false },
      });
      const rtl = roster.languages.some((l: { tag: string; rtl?: boolean }) => l.tag === lang && l.rtl);
      this.emitFile({
        type: 'asset',
        fileName: lang === 'en' ? 'support.html' : `support.${lang}.html`,
        source: renderSupportPage(template, i18n.t, lang, rtl),
      });
    }
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    base: env.VITE_BASE_PATH || '/',
    // The web build has no native shell to ask, so the label falls back to
    // this. Kept in step with glow-app's package.json version.
    define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_COMMIT__: JSON.stringify(commit()) },
    plugins: [
      react(),
      wasm(),
      nodePolyfills(),
      allowLocalClusterCsp(),
      supportPages(),
    ],
    server: {
      host: env.VITE_SERVER_HOST || 'localhost',
      allowedHosts: env.VITE_SERVER_ALLOWED_HOSTS
        ? env.VITE_SERVER_ALLOWED_HOSTS.split(',')
        : [],
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Opener-Policy': 'same-origin',
      },
      fs: {
        // Allow serving files from project root and node_modules
        allow: ['..'],
      },
    },
    resolve: {
      alias: {
        '@': '/src',
      },
    },
    build: {
      target: 'esnext',
      outDir: 'dist',
      assetsDir: 'assets',
      // An inlined font becomes a data: URL, which the CSP's font-src 'self' refuses.
      assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined),
      // Dev only. A production map ships the full unminified source of the
      // seed, app-lock and passkey services inside the IPA / AAB, readable
      // by unzipping the store binary.
      sourcemap: mode !== 'production',
      chunkSizeWarningLimit: 1700,
    },
    optimizeDeps: {
      exclude: ['@breeztech/breez-sdk-spark'],
    }
  };
});
