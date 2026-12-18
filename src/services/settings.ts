import type { MaxOnchainFee } from "@breeztech/breez-sdk-spark/web";
import type { Network } from "@breeztech/breez-sdk-spark";
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { STABLE_BALANCE_CONVERSION_KINDS, type StableBalanceFailure } from "../utils/stableBalanceFailure";
import i18n from "i18next";
/** Provider identifiers matching the SDK's BuyBitcoinRequest tagged union */
export type BuyBitcoinProvider = 'moonpay' | 'cashApp' | 'mtPelerin';

/**
 * iOS surfaces Cash App only, and only while it is installed: what is left
 * there is a hand-off to an app the user already has, not the purchase link
 * App Review read as Glow operating an exchange (#281). MoonPay and Mt Pelerin
 * are such purchase links, so they stay off iOS. Web and Android keep every
 * provider.
 * `cashAppInstalled` comes from useCashAppInstalled() and is ignored off iOS.
 */
export function filterProvidersByPlatform(
  providers: BuyBitcoinProvider[],
  cashAppInstalled: boolean,
): BuyBitcoinProvider[] {
  if (Capacitor.getPlatform() !== 'ios') return providers;
  return cashAppInstalled ? providers.filter((p) => p === 'cashApp') : [];
}

/**
 * Whether the provider list is worth offering in Settings. iOS is not a
 * shorter version of that list: it has one destination and no MoonPay, so
 * there is nothing to order or switch off. Adding funds from Cash App is its
 * own thing there, sharing the flow rather than the settings.
 */
export function hasBuyProviderSettings(): boolean {
  return Capacitor.getPlatform() !== 'ios';
}

/**
 * iOS names the destination instead of the act, since "Buy" is what App Review
 * read as Glow selling bitcoin. Other platforms keep their existing wording.
 */
export function buyCopy(elsewhere: string): string {
  return Capacitor.getPlatform() === 'ios' ? i18n.t('buy.addFundsFromCashApp') : elsewhere;
}

/**
 * The header pill drops its label on iOS: "Add funds from Cash App" does not
 * fit next to the Refund pill on a small phone, and truncating it would leave
 * wording App Review reads differently than intended. The icon keeps its name
 * as an aria-label. It also carries Cash App's own mark rather than the
 * generic currency glyph, since naming the destination is the whole point.
 */
export function isBuyIconOnly(): boolean {
  return Capacitor.getPlatform() === 'ios';
}

/** Whether the SDK offers this provider on mainnet only. */
export function isMainnetOnlyProvider(provider: BuyBitcoinProvider): boolean {
  return provider === 'cashApp' || provider === 'mtPelerin';
}

/** Filter out providers unavailable on the current network */
export function filterProvidersByNetwork(providers: BuyBitcoinProvider[], network?: Network): BuyBitcoinProvider[] {
  if (network === 'mainnet') return providers;
  return providers.filter((p) => !isMainnetOnlyProvider(p));
}

export interface UserSettings {
  depositMaxFee: MaxOnchainFee;
  /**
   * Last value entered for each limit type, so switching the type back and
   * forth keeps what the user chose instead of resetting to the default.
   * Only the active type is what the SDK is given.
   */
  depositMaxFeeByType?: Partial<Record<DepositMaxFeeType, number>>;
  syncIntervalSecs?: number;
  lnurlDomain?: string;
  preferSparkOverLightning?: boolean;
}

export interface FiatSettings {
  // Ordered list of selected currency IDs (e.g., ['USD', 'EUR', 'GBP'])
  selectedCurrencies: string[];
}

/** All known buy bitcoin providers, in default display order */
export const ALL_BUY_PROVIDERS: BuyBitcoinProvider[] = ['moonpay', 'cashApp', 'mtPelerin'];

const SETTINGS_KEY = 'user_settings_v1';
const FIAT_SETTINGS_KEY = 'fiat_settings_v1';
const ACTIVE_FIAT_KEY = 'fiat_active_currency';
const BUY_PROVIDERS_KEY = 'buy_providers_v1';
const BUY_PROVIDERS_KNOWN_KEY = 'buy_providers_known_v1';
/** The providers a stored list written before the known key could have held. */
const BUY_PROVIDERS_BEFORE_KNOWN_KEY: BuyBitcoinProvider[] = ['moonpay', 'cashApp'];

export type DepositMaxFeeType = MaxOnchainFee['type'];

/**
 * Deposits are claimed automatically while the claim fee stays under this
 * limit. Each type carries its own default, so switching type gives a
 * sensible starting value rather than reusing a number in the wrong unit.
 */
export const DEFAULT_DEPOSIT_MAX_FEE_BY_TYPE: Record<DepositMaxFeeType, number> = {
  fixed: 500,
  rate: 1,
  networkRecommended: 0,
};

const defaultSettings: UserSettings = {
  depositMaxFee: { type: 'fixed', amount: DEFAULT_DEPOSIT_MAX_FEE_BY_TYPE.fixed },
};

/** The number carried by a limit, whatever unit its type uses. */
export function depositMaxFeeValue(fee: MaxOnchainFee): number {
  if (fee.type === 'fixed') return fee.amount;
  if (fee.type === 'rate') return fee.satPerVbyte;
  return fee.leewaySatPerVbyte;
}

/**
 * Build a limit from what the user typed. Returns null when the field holds
 * nothing usable, which the caller treats as "leave the stored limit alone":
 * persisting a malformed one would fail validation on the next read and take
 * every other setting down with it.
 */
export function buildDepositMaxFee(type: DepositMaxFeeType, input: string): MaxOnchainFee | null {
  const n = Number(input);
  if (input.trim() === '' || !Number.isFinite(n) || n < 0) return null;
  // Every variant is a u64 in the SDK, rates included. A fraction crossing
  // the wasm boundary fails to deserialize and takes the connection with it,
  // so round down rather than hand one over.
  if (type === 'fixed') return { type: 'fixed', amount: Math.floor(n) };
  if (type === 'rate') return { type: 'rate', satPerVbyte: Math.floor(n) };
  return { type: 'networkRecommended', leewaySatPerVbyte: Math.floor(n) };
}

/** Starting field value for every limit type: the active limit first, then what was last entered for that type, then its default. */
export function depositMaxFeeDrafts(settings: UserSettings): Record<DepositMaxFeeType, string> {
  const byType = settings.depositMaxFeeByType ?? {};
  const draft = (type: DepositMaxFeeType) =>
    String(
      settings.depositMaxFee.type === type
        ? depositMaxFeeValue(settings.depositMaxFee)
        : byType[type] ?? DEFAULT_DEPOSIT_MAX_FEE_BY_TYPE[type],
    );
  return { fixed: draft('fixed'), rate: draft('rate'), networkRecommended: draft('networkRecommended') };
}

const defaultFiatSettings: FiatSettings = {
  selectedCurrencies: ['USD'],
};

// In-memory cache for localStorage reads (js-cache-storage optimization)
const storageCache = new Map<string, string | null>();

function getCachedItem(key: string): string | null {
  if (!storageCache.has(key)) {
    storageCache.set(key, localStorage.getItem(key));
  }
  return storageCache.get(key) ?? null;
}

function setCachedItem(key: string, value: string): void {
  localStorage.setItem(key, value);
  storageCache.set(key, value);
}

function removeCachedItem(key: string): void {
  localStorage.removeItem(key);
  storageCache.delete(key);
}

/** Drops any remembered per-type value that is not a usable number. */
function sanitizeFeeByType(raw: unknown): UserSettings['depositMaxFeeByType'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const entries = Object.entries(raw as Record<string, unknown>).filter(
    ([type, value]) => type in DEFAULT_DEPOSIT_MAX_FEE_BY_TYPE && typeof value === 'number' && Number.isFinite(value) && value >= 0,
  );
  return entries.length > 0 ? (Object.fromEntries(entries) as UserSettings['depositMaxFeeByType']) : undefined;
}

export function getSettings(): UserSettings {
  try {
    const raw = getCachedItem(SETTINGS_KEY);
    if (!raw) return defaultSettings;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    // Merge with defaults defensively
    const depositMaxFee = parsed?.depositMaxFee ?? defaultSettings.depositMaxFee;
    if (depositMaxFee) {
      // depositMaxFee comes from untrusted persisted JSON, so the typed
      // shape isn't guaranteed: read each variant's payload as `unknown`
      // and confirm it is actually a number before trusting it.
      const fee = depositMaxFee as { amount?: unknown; satPerVbyte?: unknown; leewaySatPerVbyte?: unknown };
      if (depositMaxFee.type === 'fixed' && typeof fee.amount !== 'number') {
        return defaultSettings;
      }
      if (depositMaxFee.type === 'rate' && typeof fee.satPerVbyte !== 'number') {
        return defaultSettings;
      }
      if (depositMaxFee.type === 'networkRecommended' && typeof fee.leewaySatPerVbyte !== 'number') {
        return defaultSettings;
      }
    }
    const byType = parsed.depositMaxFeeByType;
    const out: UserSettings = {
      depositMaxFee: depositMaxFee as MaxOnchainFee,
      depositMaxFeeByType: sanitizeFeeByType(byType),
      syncIntervalSecs: typeof parsed.syncIntervalSecs === 'number' ? parsed.syncIntervalSecs : undefined,
      // Settings once saved the SDK default here, which pinned devices to breez.tips.
      lnurlDomain: typeof parsed.lnurlDomain === 'string' && parsed.lnurlDomain !== 'breez.tips' ? parsed.lnurlDomain : undefined,
      preferSparkOverLightning: typeof parsed.preferSparkOverLightning === 'boolean' ? parsed.preferSparkOverLightning : undefined,
    };
    return out;
  } catch {
    return defaultSettings;
  }
}

export function saveSettings(settings: UserSettings): void {
  setCachedItem(SETTINGS_KEY, JSON.stringify(settings));
}

/**
 * Hold every wallet in Spark private mode. Private mode is not optional in
 * Glow, so this runs on every connect rather than one time.
 *
 * `Config.privateEnabledDefault` is applied only to storage the SDK has never
 * initialized, so wallets used before that default (or seeds restored from
 * another app) keep whatever they had. Writes only when the setting is off,
 * to keep repeat connects off the sync record.
 */
export async function ensureSparkPrivateMode(sdk: {
  getUserSettings(): Promise<{ sparkPrivateModeEnabled: boolean }>;
  updateUserSettings(request: { sparkPrivateModeEnabled: boolean }): Promise<unknown>;
}): Promise<void> {
  const current = await sdk.getUserSettings();
  if (current.sparkPrivateModeEnabled) return;
  await sdk.updateUserSettings({ sparkPrivateModeEnabled: true });
}

export function getFiatSettings(): FiatSettings {
  try {
    const raw = getCachedItem(FIAT_SETTINGS_KEY);
    if (!raw) return defaultFiatSettings;
    const parsed = JSON.parse(raw) as Partial<FiatSettings>;
    return {
      selectedCurrencies: Array.isArray(parsed.selectedCurrencies)
        ? parsed.selectedCurrencies
        : defaultFiatSettings.selectedCurrencies,
    };
  } catch {
    return defaultFiatSettings;
  }
}

const fiatListeners = new Set<() => void>();

/** Lets a mounted screen (the balance header sits under Settings) see the selection change without a restart. */
export function subscribeFiatSettings(listener: () => void): () => void {
  fiatListeners.add(listener);
  return () => { fiatListeners.delete(listener); };
}

export function saveFiatSettings(settings: FiatSettings): void {
  setCachedItem(FIAT_SETTINGS_KEY, JSON.stringify(settings));
  fiatListeners.forEach((listener) => listener());
}

/**
 * The fiat currency the balance header is showing: the one the user last
 * cycled to, else the top of their list. Other fiat surfaces read this so
 * they denominate in the same currency the balance does.
 */
export function getDisplayFiatCurrency(): string {
  const { selectedCurrencies } = getFiatSettings();
  const active = getCachedItem(ACTIVE_FIAT_KEY);
  return active && selectedCurrencies.includes(active)
    ? active
    : (selectedCurrencies[0] ?? 'USD');
}

export function setDisplayFiatCurrency(currencyId: string): void {
  setCachedItem(ACTIVE_FIAT_KEY, currencyId);
}

// Stable Balance disclaimer acceptance (one-time)
const STABLE_DISCLAIMER_KEY = 'stable_balance_disclaimer_accepted';

export function hasAcceptedStableDisclaimer(): boolean {
  return getCachedItem(STABLE_DISCLAIMER_KEY) === 'true';
}

export function setStableDisclaimerAccepted(): void {
  setCachedItem(STABLE_DISCLAIMER_KEY, 'true');
}

// Stable Balance active ticker cache (for instant UI on reload)
const STABLE_TICKER_KEY = 'stable_balance_active_ticker';

export function getCachedStableTicker(): string | null {
  return getCachedItem(STABLE_TICKER_KEY);
}

export function setCachedStableTicker(ticker: string | null): void {
  if (ticker) {
    setCachedItem(STABLE_TICKER_KEY, ticker);
  } else {
    removeCachedItem(STABLE_TICKER_KEY);
  }
}

/**
 * Durable native mirror of the active stable ticker.
 *
 * The localStorage cache above is a same-partition value: on native it lives
 * in the WebView storage that shares fate with the SDK's IndexedDB, so an app
 * upgrade / cleared WebView data wipes both and the mode silently reverts to
 * BTC. Preferences writes to the native tier (Android SharedPreferences / iOS
 * UserDefaults, the same tier as the seed vault), which survives a WebView-
 * storage wipe — so it's the recovery source when the SDK comes up empty.
 * On web, Preferences falls back to localStorage (no durability gain, no harm).
 */
export async function getNativeStableTicker(): Promise<string | null> {
  try {
    const { value } = await Preferences.get({ key: STABLE_TICKER_KEY });
    return value ?? null;
  } catch {
    return null;
  }
}

export async function setNativeStableTicker(ticker: string | null): Promise<void> {
  try {
    if (ticker) {
      await Preferences.set({ key: STABLE_TICKER_KEY, value: ticker });
    } else {
      await Preferences.remove({ key: STABLE_TICKER_KEY });
    }
  } catch {
    // Best-effort: the localStorage cache still covers the non-wipe path.
  }
}

// Stable Balance restore prompt (one-time per wallet)
// The USD balance (token base units) last answered on this device, by the
// restore prompt or a mode switch. It replaced a one-time flag that silenced the
// prompt for good, even after another device converted the balance to USD.
const STABLE_RESTORE_ACKNOWLEDGED_KEY = 'stable_balance_restore_acknowledged';
const LEGACY_STABLE_RESTORE_PROMPTED_KEY = 'stable_balance_restore_prompted';

export function getStableRestoreAcknowledged(): bigint | null {
  const value = getCachedItem(STABLE_RESTORE_ACKNOWLEDGED_KEY);
  if (value === null) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function setStableRestoreAcknowledged(balance: bigint): void {
  setCachedItem(STABLE_RESTORE_ACKNOWLEDGED_KEY, balance.toString());
}

export function clearStableRestorePrompted(): void {
  removeCachedItem(STABLE_RESTORE_ACKNOWLEDGED_KEY);
  removeCachedItem(LEGACY_STABLE_RESTORE_PROMPTED_KEY);
}

// The SDK's retry delay survives a restart but its failure event does not
// replay, so the last reported failure is kept here until it settles.
const STABLE_CONVERSION_FAILURE_KEY = 'stable_balance_conversion_failure';

export function getStableConversionFailure(): StableBalanceFailure | null {
  const value = getCachedItem(STABLE_CONVERSION_FAILURE_KEY);
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value) as Partial<StableBalanceFailure>;
    if (!parsed.kind || !STABLE_BALANCE_CONVERSION_KINDS.includes(parsed.kind)) return null;
    return {
      kind: parsed.kind,
      retryAt: typeof parsed.retryAt === 'number' ? parsed.retryAt : undefined,
    };
  } catch {
    return null;
  }
}

export function setStableConversionFailure(failure: StableBalanceFailure | null): void {
  if (failure) {
    setCachedItem(STABLE_CONVERSION_FAILURE_KEY, JSON.stringify(failure));
  } else {
    removeCachedItem(STABLE_CONVERSION_FAILURE_KEY);
  }
}

/** Ordered list of enabled providers. Providers not in the list are disabled. */
/**
 * The enabled providers, in the user's order. A provider added since the list
 * was saved joins it switched on and last, once: the known key records that it
 * was offered, so turning it off afterwards sticks.
 */
export function getBuyProviderSettings(): BuyBitcoinProvider[] {
  try {
    const raw = getCachedItem(BUY_PROVIDERS_KEY);
    if (!raw) return [...ALL_BUY_PROVIDERS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...ALL_BUY_PROVIDERS];
    // Filter to only known providers, preserving order
    const stored = parsed.filter((p: unknown): p is BuyBitcoinProvider =>
      typeof p === 'string' && ALL_BUY_PROVIDERS.includes(p as BuyBitcoinProvider)
    );
    const knownRaw = getCachedItem(BUY_PROVIDERS_KNOWN_KEY);
    const known: unknown[] = knownRaw ? JSON.parse(knownRaw) : BUY_PROVIDERS_BEFORE_KNOWN_KEY;
    const added = ALL_BUY_PROVIDERS.filter((p) => !known.includes(p) && !stored.includes(p));
    if (added.length === 0 && knownRaw) return stored;
    const next = [...stored, ...added];
    saveBuyProviderSettings(next);
    return next;
  } catch {
    return [...ALL_BUY_PROVIDERS];
  }
}

export function saveBuyProviderSettings(enabledProviders: BuyBitcoinProvider[]): void {
  setCachedItem(BUY_PROVIDERS_KEY, JSON.stringify(enabledProviders));
  setCachedItem(BUY_PROVIDERS_KNOWN_KEY, JSON.stringify(ALL_BUY_PROVIDERS));
}

/** Clear the network URL parameter, resetting to mainnet on next load. */
export function clearNetworkOverride(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has('network')) {
    url.searchParams.delete('network');
    window.history.replaceState({}, '', url.toString());
  }
}

const DEV_MODE_KEY = 'spark-dev-mode';

/**
 * `?dev=true` in the URL, read once per page load. Deliberately never
 * written to storage: a link would otherwise leave the dev surfaces
 * (database export, network switch) on for the life of the install, with
 * nothing on screen saying so. Only the settings tap toggle persists.
 */
const devModeFromUrl =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('dev') === 'true';

export function isDevMode(): boolean {
  if (devModeFromUrl) return true;
  // Startup picks the language through this, before any error handling is in
  // place. With site data blocked the read throws, and that must not take the
  // whole launch with it: treat it as dev mode off.
  try {
    return localStorage.getItem(DEV_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setDevMode(enabled: boolean): void {
  localStorage.setItem(DEV_MODE_KEY, String(enabled));
}

/**
 * Check if console logging is enabled.
 * Controlled via VITE_CONSOLE_LOGGING env var when present; defaults to dev mode.
 */
export function isConsoleLoggingEnabled(): boolean {
  const envValue = import.meta.env.VITE_CONSOLE_LOGGING;

  if (typeof envValue === 'string') {
    const normalized = envValue.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }

  // Default: enabled in dev, disabled in production
  return import.meta.env.DEV;
}
