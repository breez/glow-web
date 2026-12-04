import { keyRecorder } from './translationFeedback';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { Device } from '@capacitor/device';
import { Preferences } from '@capacitor/preferences';
import { isDevMode } from './settings';

import shipping from '../locales/shipping.json';
import roster from '../locales/languages.json';
import enCommon from '../locales/en/common.json';
import enCritical from '../locales/en/critical.json';

export const FALLBACK_LANGUAGE = 'en';
export const LANGUAGE_KEY = 'language_v1';

/**
 * `critical` is the money path: recovery phrase, send confirmations, fee
 * disclosure, anything saying an action cannot be undone. Split out so a
 * language can be gated on a human having read those strings specifically.
 * See locales/README.md.
 */
export const NAMESPACES = ['common', 'critical'] as const;

interface LocaleMeta {
  /** Endonym, for the picker. */
  name: string;
  /** Written right to left. Drives `dir`, and with it every logical property. */
  rtl?: boolean;
  /**
   * One character outside Latin-1, used to warm the right font subset. Absent
   * when the language is written entirely within Latin-1. See `warmupSample`.
   */
  warmup?: string;
}

/**
 * Every language with a home for its files, whether or not it is served.
 * Derived from locales/languages.json rather than written out again here: the
 * endonym, the writing direction and the font warmup all come off the same
 * row the harness translates from, so the picker cannot offer a language the
 * harness does not know or mirror one it does not mark.
 */
export const LOCALES: Record<string, LocaleMeta> = {
  en: { name: 'English' },
  ...Object.fromEntries(
    roster.languages.map((l) => [
      l.tag,
      { name: l.endonym, ...('rtl' in l ? { rtl: l.rtl } : {}), ...('warmup' in l ? { warmup: l.warmup } : {}) },
    ]),
  ),
};

/**
 * The languages actually served, which is not the same as having a
 * translation. Volunteer work arrives partial, and a reader is better off in
 * English than in a half-translated send screen. A language joins once a
 * speaker has reviewed its `critical` bundle.
 *
 * Kept in its own JSON file because the native side reads it too: the iOS and
 * Android locale declarations must list exactly these, or the OS offers a
 * language it then renders in English. See scripts/ci/check-locale-declarations.sh
 * in the app repository.
 */
export const SHIPPING_LANGUAGES: readonly string[] = shipping;

/**
 * What the picker offers and what startup will restore. Dev mode widens it to
 * every language that has files, so an unreviewed translation can be read in
 * place; otherwise reviewing one means changing the whole device's language. It
 * gates startup too, not just the picker, or a chosen language would be
 * discarded on the next launch.
 */
export function selectableLanguages(): readonly string[] {
  return isDevMode() ? translatedLanguages() : SHIPPING_LANGUAGES;
}

/**
 * One lazily fetched chunk per file, so a reader downloads only their own
 * language. English is excluded because it is imported eagerly above: it
 * backs every missing key everywhere, so it must be resident before first
 * render.
 */
const BUNDLES = import.meta.glob<{ default: Record<string, string> }>([
  '../locales/*/*.json',
  '!../locales/en/*.json',
]);

/**
 * Languages with a bundle for every namespace, in LOCALES order. One namespace
 * short is not offered either: the rest of LOCALES is work nobody has started,
 * and a half-started language would render mostly English under a native name,
 * which reads worse than not being listed at all.
 */
export function translatedLanguages(): string[] {
  const counts = new Map<string, number>();
  for (const path of Object.keys(BUNDLES)) {
    const [, , lang, file] = path.split('/');
    if (lang && NAMESPACES.includes(file!.replace('.json', '') as (typeof NAMESPACES)[number])) {
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
  }
  return Object.keys(LOCALES).filter(
    (l) => l === FALLBACK_LANGUAGE || counts.get(l) === NAMESPACES.length,
  );
}

/**
 * Pure so the branching can be tested without plugin doubles. A stored choice
 * wins over the system one. Both match on the base subtag, so `pt-BR` and
 * `pt-PT` both land on `pt`. Anything unshipped falls back to English rather
 * than to a half-translated near match.
 */
export function pickLanguage(
  stored: string | null,
  systemTag: string | null,
  shipping: readonly string[] = SHIPPING_LANGUAGES,
): string {
  // The exact tag first, the base subtag second. A device reporting pt-BR
  // should get Brazilian Portuguese where it ships and European otherwise,
  // and zh-Hans has no base to fall back to: 'zh' is in no roster, so
  // matching on the base alone would hand a Chinese reader English.
  // Matched case-insensitively, since a platform may report zh-hans.
  const byLower = new Map(shipping.map((tag) => [tag.toLowerCase(), tag]));
  // A Chinese device sends zh-TW or zh-Hans-CN, never the bare script tag the
  // rosters use. The region's likely script decides: Taiwan, Hong Kong and
  // Macau read Traditional, the rest Simplified.
  const byScript = (tag: string): string | undefined => {
    try {
      const { language, script } = new Intl.Locale(tag).maximize();
      return script ? byLower.get(`${language}-${script}`.toLowerCase()) : undefined;
    } catch {
      return undefined;
    }
  };
  const match = (tag: string): string | undefined => {
    const parts = tag.split(/[-_]/).filter(Boolean);
    if (parts.length === 0) return undefined;
    return byLower.get(parts.join('-').toLowerCase()) ?? byLower.get(parts[0]!.toLowerCase()) ?? byScript(parts.join('-'));
  };
  return (stored && match(stored)) || (systemTag && match(systemTag)) || FALLBACK_LANGUAGE;
}

async function readStoredLanguage(): Promise<string | null> {
  try {
    const { value } = await Preferences.get({ key: LANGUAGE_KEY });
    return value ?? null;
  } catch {
    return null;
  }
}

/**
 * Deliberately not `navigator.language`: in a WKWebView that reports the
 * localizations the app bundle claims, not the reader's preference order, so a
 * Hungarian reader reads as English until the bundle lists `hu`. The plugin
 * reads the OS preference directly and picks up the per-app language setting.
 */
async function detectSystemTag(): Promise<string | null> {
  try {
    const { value } = await Device.getLanguageTag();
    if (value) return value;
  } catch {
    /* plugin unavailable; fall through to the browser's answer */
  }
  return typeof navigator === 'undefined' ? null : navigator.language ?? null;
}

let deviceTag: string | null = null;

export async function resolveLanguage(): Promise<string> {
  const [stored, systemTag] = await Promise.all([readStoredLanguage(), detectSystemTag()]);
  deviceTag = systemTag;
  return pickLanguage(stored, systemTag, selectableLanguages());
}

/**
 * The locale numbers and amounts are written in. The app language carries no
 * region, so the device tag stands in while it is the same language: a Swiss
 * German reader gets Swiss digit grouping, not Germany's.
 */
export function formatLocale(language: string = i18next.language || FALLBACK_LANGUAGE): string {
  const base = (tag: string) => tag.split(/[-_]/)[0]!.toLowerCase();
  if (!deviceTag || base(deviceTag) !== base(language)) return language;
  try {
    return Intl.getCanonicalLocales(deviceTag.replace(/_/g, '-'))[0] ?? language;
  } catch {
    return language;
  }
}

async function loadBundles(language: string): Promise<void> {
  if (language === FALLBACK_LANGUAGE) return; // already resident
  await Promise.all(
    NAMESPACES.map(async (ns) => {
      const load = BUNDLES[`../locales/${language}/${ns}.json`];
      if (!load) return; // namespace not started yet; English fills in
      try {
        const mod = await load();
        i18next.addResourceBundle(language, ns, mod.default, true, true);
      } catch {
        /* a missing chunk must not stop startup; English fills in */
      }
    }),
  );
}

/** Whether a language is written right to left. Unknown languages are not. */
export const isRtl = (language: string): boolean => LOCALES[language]?.rtl === true;

/**
 * Keeps ₿ in front of its number in right-to-left text. After Arabic letters
 * the digits resolve as Arabic numbers, which leaves the sign to the text's
 * direction, so "₿10" draws as "10₿". A left-to-right isolate holds them together.
 */
export const isolateAmounts = (text: string): string => text.replace(/₿[\d\s]*\d/g, '\u2066$&\u2069');

export const amountIsolator = {
  type: 'postProcessor' as const,
  name: 'isolateAmounts',
  process: (value: string, _key: unknown, options: { lng?: string }, translator: { language?: string }) => {
    const language = options.lng ?? translator.language;
    return language && isRtl(language) ? isolateAmounts(value) : value;
  },
};

/**
 * Load-bearing, not cosmetic: `lang` is what makes `text-transform: uppercase`
 * produce İ rather than I in Turkish, drives hyphenation, and tells a screen
 * reader which voice to use.
 *
 * `dir` is what every logical property and every `rtl:` utility reads, so it
 * is set here beside `lang` rather than anywhere else: the two must never
 * disagree, or a switch into Arabic leaves the layout still running
 * left to right.
 */
function applyDocumentLanguage(language: string): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language;
  document.documentElement.dir = isRtl(language) ? 'rtl' : 'ltr';
}

/**
 * Sample text for `document.fonts.load()`. The faces carry a `unicode-range`,
 * so warming with Latin text warms only the Latin file and the language's own
 * accented characters would paint as nothing under `font-display: block`.
 * `BESbswy` is the browser default sample, kept so Latin is still warmed.
 */
export function warmupSample(): string {
  return `BESbswy${LOCALES[i18next.language]?.warmup ?? ''}`;
}

export async function initI18n(): Promise<string> {
  const language = await resolveLanguage();

  await i18next.use(initReactI18next).use(keyRecorder).use(amountIsolator).init({
    postProcess: ['recordKey', 'isolateAmounts'],
    postProcessPassResolved: true,
    lng: language,
    fallbackLng: FALLBACK_LANGUAGE,
    // Every language with files, not the shipping list: dev mode can widen the
    // selection after init, and i18next freezes this at init. The real gate is
    // pickLanguage and setLanguage, which is where it can respond to the change.
    supportedLngs: Object.keys(LOCALES),
    ns: NAMESPACES,
    defaultNS: 'common',
    resources: { [FALLBACK_LANGUAGE]: { common: enCommon, critical: enCritical } },
    // React escapes interpolated values already; escaping here would double it.
    interpolation: { escapeValue: false },
    returnNull: false,
  });

  await loadBundles(language);
  // init ran with only English resident, so it set resolvedLanguage to 'en'.
  // i18next works it out again only on a language change.
  await i18next.changeLanguage(language);
  applyDocumentLanguage(language);
  return language;
}

export async function setLanguage(language: string): Promise<void> {
  if (!selectableLanguages().includes(language)) return;
  try {
    await Preferences.set({ key: LANGUAGE_KEY, value: language });
  } catch {
    // Site data blocked: the choice cannot persist, but it still applies to this session.
  }
  await loadBundles(language);
  await i18next.changeLanguage(language);
  applyDocumentLanguage(language);
  // Startup warms the font subset behind the splash. A switch at runtime has no
  // splash to hide behind, and font-display: block would paint the new
  // language's accented characters as nothing until the file arrived.
  const sample = warmupSample();
  for (const family of ['Plus Jakarta Sans', 'Manrope']) {
    void document.fonts?.load(`400 1rem "${family}"`, sample).catch(() => undefined);
  }
}
