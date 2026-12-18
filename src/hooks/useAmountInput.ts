import { useCallback, useMemo, useState } from 'react';
import { useStableBalance } from '../contexts/StableBalanceContext';
import { useFiatData } from '../contexts/FiatDataContext';
import {
  FALLBACK_SATS_PER_USD,
  MIN_SATS_QUICK_AMOUNT,
  buildFiatDisplayConfig,
  parseAmountToSats,
  sanitizeTokenInput,
  tokenAmountDisplaysAsZero,
  type QuickAmountScale,
  type TokenDisplayConfig,
} from '../utils/tokenFormatting';
import { normalizeDecimalInput } from '../utils/decimalInput';
import type { Sats } from '../types/sats';
import { getDisplayFiatCurrency, getFiatSettings } from '../services/settings';

export interface FiatOverride {
  config: TokenDisplayConfig;
  btcFiatRate: number;
  /** Start the input in fiat mode (USD-denominated flows like cross-chain)
   *  instead of sats with fiat as a toggleable secondary option. */
  startInFiat: boolean;
}

/**
 * Fiat override for amount inputs, built from live fiat data. Lets a
 * BTC-balance user type a fiat amount: it is converted to sats client-side.
 *
 * Returns undefined while that currency's rate hasn't loaded, so callers offer
 * no fiat entry that can't parse. Exception: `startInFiat` flows (cross-chain
 * "Send USD") are USD-denominated by design and must not fall back to sats
 * entry, so they keep the config even before the rate arrives.
 */
export function useFiatOverride(currencyId = 'USD', startInFiat = false): FiatOverride | undefined {
  const { fiatCurrencies, fiatRates } = useFiatData();
  return useMemo(() => {
    const btcFiatRate = fiatRates.find(r => r.coin === currencyId)?.value ?? 0;
    if (!startInFiat && btcFiatRate <= 0) return undefined;
    return { config: buildFiatDisplayConfig(currencyId, fiatCurrencies), btcFiatRate, startInFiat };
  }, [currencyId, startInFiat, fiatCurrencies, fiatRates]);
}

/**
 * The fiat currency an amount input is entered in, starting from the one the
 * balance header shows. `step` is the denomination switch: ₿, then each
 * selected currency with a rate from the header's onward (wrapping), then ₿.
 */
export function useFiatRotation() {
  const { fiatRates } = useFiatData();
  const headerFiatId = getDisplayFiatCurrency();
  // null follows the header, set once the user steps to another currency.
  const [pickedFiatId, setPickedFiatId] = useState<string | null>(null);
  const activeFiatId = pickedFiatId ?? headerFiatId;
  const fiatIds = getFiatSettings().selectedCurrencies
    .filter(id => fiatRates.some(r => r.coin === id && r.value > 0));

  const step = (input: Pick<UseAmountInputResult, 'isTokenMode' | 'isStableBalanceActive' | 'resetAmount' | 'toggleDenomination'>) => {
    const nextFiatId = fiatIds[(fiatIds.indexOf(activeFiatId) + 1) % fiatIds.length];
    if (input.isTokenMode && !input.isStableBalanceActive && nextFiatId && nextFiatId !== headerFiatId) {
      setPickedFiatId(nextFiatId);
      input.resetAmount();
      return;
    }
    setPickedFiatId(null);
    input.toggleDenomination();
  };

  return { activeFiatId, step };
}

export interface UseAmountInputOptions {
  /** Pre-fill the input on mount (e.g. when re-opening a dialog with a value). */
  initialAmount?: string;
  /** User's BTC balance in sats. Required for the BTC→token display helpers. */
  balanceSats?: number;
  /** User's token balance in base units. Required for the token-balance display helper. */
  tokenBalance?: bigint;
  /**
   * Fiat input config for flows that denominate in a fiat currency *without*
   * holding a stable-balance token (a BTC send with the USD toggle, or
   * cross-chain "Send USD"). Only takes effect when stable balance is
   * inactive; when active, the stable-balance config wins. When present, the
   * hook uses this config/rate for fiat-mode parsing and display: the fiat
   * amount is converted to sats via `btcFiatRate`. See `useUsdFiatOverride`.
   */
  fiatOverride?: FiatOverride;
}

export interface UseAmountInputResult {
  // ----- Input state -----
  /** Display string bound to the input. Holds fiat in token mode, sats otherwise. */
  amountInput: string;
  /** Set the input from a user-typed value; sanitizes per current mode. */
  setAmount: (value: string) => void;
  /**
   * Set the input from a known-good value (e.g. quick-amount buttons, send-all).
   * Skips sanitization — the caller is responsible for passing a sane string.
   */
  setAmountInput: (value: string) => void;
  /** Clear the input. */
  resetAmount: () => void;

  // ----- Mode -----
  isTokenMode: boolean;
  setIsTokenMode: (value: boolean | ((prev: boolean) => boolean)) => void;
  /** Toggle between fiat (token) and sats; clears the input. */
  toggleDenomination: () => void;

  // ----- Stable balance state (encapsulated; no need to call useStableBalance) -----
  /** True when stable balance is currently active — gates the CurrencySwitcher. */
  isStableBalanceActive: boolean;
  /**
   * The stable token `config` describes. Null while stable balance is off,
   * even with a saved label: `config` is then a plain fiat currency, so an
   * amount in its units must not be sent as the token's.
   */
  tokenIdentifier: string | null;
  /** Token symbol for display (e.g. "$"). Null when not configured. */
  tokenSymbol: string | null;
  /** Underlying display config — escape hatch for callers that need the full shape. */
  config: TokenDisplayConfig | null;
  /** BTC→fiat rate. Escape hatch; prefer the formatting helpers. */
  btcFiatRate: number;
  /**
   * The denomination quick amounts are drawn in: how many of its units make a
   * dollar, and the smallest unit worth offering. The rate is 0 until the USD
   * one loads, which is what fiat entry waits on.
   */
  quickAmountScale: QuickAmountScale;

  // ----- Parsing -----
  /** Parse the current input (or a passed string) to a validated Sats value. */
  parseToSats: (input?: string) => Sats | null;
  /** Current input parsed to Sats; null when input is empty or invalid. */
  amountSats: Sats | null;

  // ----- Display helpers -----
  /**
   * The user's full token balance formatted as a display string (e.g. "10.50").
   * Null when there's no token balance or no display config. Used as the Send
   * All target value in token mode.
   */
  tokenBalanceDisplay: string | null;
  /**
   * Convert a sats value to a token display string (e.g. 50000 → "38.96").
   * Returns null if the result rounds below the displayable threshold (e.g.
   * <$0.01). Used to render BTC sats in token mode without dropping a raw
   * sats integer into a fiat-denominated input.
   */
  formatSatsAsTokenDisplay: (sats: number) => string | null;
  /**
   * Whether Send All in token mode would be unusable (combined balance rounds
   * below the displayable threshold). Components use this to disable the
   * Send All button instead of letting the user click it for no effect.
   */
  tokenSendAllBelowThreshold: boolean;
}

/**
 * Single source of truth for amount input behavior across send, buy, and
 * receive flows. Owns:
 *
 *   - Input string state with mode-aware sanitization
 *   - Token (fiat) vs sats mode toggle, initialized from StableBalanceContext
 *   - Auto-reset to sats mode when stable balance is deactivated mid-flow
 *   - fiat→sats parsing via the shared `parseAmountToSats` utility
 *   - Display helpers for token-balance, BTC-as-fiat, and sub-threshold checks
 *
 * Consumers should NOT call `useStableBalance()` directly for amount-input
 * concerns — pass balances in here and use the returned helpers.
 */
export function useAmountInput(options: UseAmountInputOptions = {}): UseAmountInputResult {
  const { initialAmount = '', balanceSats, tokenBalance, fiatOverride } = options;
  const stableBalance = useStableBalance();
  const { fiatRates } = useFiatData();

  // When stable balance is off, a fiat override (USD toggle, cross-chain
  // "Send USD") supplies the currency config + rate so the user can still
  // denominate in fiat. Stable balance always wins when active.
  const config = stableBalance.isActive ? stableBalance.displayConfig : (fiatOverride?.config ?? null);
  const btcFiatRate = stableBalance.isActive ? stableBalance.btcFiatRate : (fiatOverride?.btcFiatRate ?? 0);

  const [isTokenMode, setIsTokenMode] = useState(
    stableBalance.isActive || (fiatOverride?.startInFiat ?? false),
  );
  const [amountInput, setAmountInput] = useState(initialAmount);

  // Adjust-state-on-prop-change pattern (React docs): when stable
  // balance flips off mid-flow, drop token mode and clear the input
  // so the no-longer-toggleable fiat value doesn't get stuck. Skipped when a
  // fiat override is in play — fiat mode is intentional there, not stale.
  const [prevStableActive, setPrevStableActive] = useState(stableBalance.isActive);
  if (prevStableActive !== stableBalance.isActive) {
    setPrevStableActive(stableBalance.isActive);
    if (!stableBalance.isActive && isTokenMode && !fiatOverride) {
      setIsTokenMode(false);
      setAmountInput('');
    }
  }

  const setAmount = useCallback(
    (value: string) => {
      if (isTokenMode && config) {
        const sanitized = sanitizeTokenInput(normalizeDecimalInput(value), config.fractionSize);
        if (sanitized !== null) setAmountInput(sanitized);
      } else {
        setAmountInput(value.replace(/[^0-9]/g, ''));
      }
    },
    [isTokenMode, config],
  );

  const resetAmount = useCallback(() => setAmountInput(''), []);

  const toggleDenomination = useCallback(() => {
    setIsTokenMode((prev) => !prev);
    setAmountInput('');
  }, []);

  // Both rates are quoted per BTC, so dividing one by the other drops BTC out
  // and leaves the cross rate against the dollar.
  const quickAmountScale = useMemo<QuickAmountScale>(() => {
    const usdPerBtc = fiatRates.find(r => r.coin === 'USD')?.value ?? 0;
    // Sats entry works without the USD rate, so it falls back rather than drop
    // its quick amounts. Fiat entry cannot parse without a rate at all, so it
    // has nothing to fall back to.
    const unitsPerUsd = usdPerBtc <= 0
      ? (isTokenMode ? 0 : FALLBACK_SATS_PER_USD)
      : (isTokenMode ? btcFiatRate / usdPerBtc : 100_000_000 / usdPerBtc);
    return { unitsPerUsd, minUnit: isTokenMode ? 0 : MIN_SATS_QUICK_AMOUNT };
  }, [fiatRates, isTokenMode, btcFiatRate]);

  const parseToSats = useCallback(
    (input?: string): Sats | null =>
      parseAmountToSats(input ?? amountInput, isTokenMode, btcFiatRate),
    [amountInput, isTokenMode, btcFiatRate],
  );

  const amountSats = useMemo(() => parseToSats(), [parseToSats]);

  const tokenBalanceDisplay = useMemo<string | null>(() => {
    if (!tokenBalance || !config) return null;
    const { decimals, fractionSize } = config;
    const divisor = BigInt(10 ** decimals);
    const wholePart = tokenBalance / divisor;
    const fractionalPart = tokenBalance % divisor;
    const fractionalStr = fractionalPart.toString().padStart(decimals, '0').slice(0, fractionSize);
    return `${wholePart}.${fractionalStr}`;
  }, [tokenBalance, config]);

  const formatSatsAsTokenDisplay = useCallback<(sats: number) => string | null>(
    (sats) => {
      if (!config || !btcFiatRate || btcFiatRate <= 0) return null;
      if (!Number.isFinite(sats) || sats <= 0) return null;
      const fiat = (sats / 100_000_000) * btcFiatRate;
      const baseUnits = BigInt(Math.round(fiat * 10 ** config.decimals));
      if (tokenAmountDisplaysAsZero(baseUnits, config)) return null;
      return fiat.toFixed(config.fractionSize);
    },
    [config, btcFiatRate],
  );

  const tokenSendAllBelowThreshold = useMemo<boolean>(() => {
    if (!isTokenMode || !config) return false;
    const threshold = BigInt(10 ** (config.decimals - config.fractionSize));
    if (tokenBalance !== undefined && tokenBalance >= threshold) return false;
    if (balanceSats !== undefined && balanceSats > 0 && btcFiatRate > 0) {
      const fiat = (balanceSats / 100_000_000) * btcFiatRate;
      const baseUnits = BigInt(Math.round(fiat * 10 ** config.decimals));
      if (baseUnits >= threshold) return false;
    }
    return true;
  }, [isTokenMode, config, tokenBalance, balanceSats, btcFiatRate]);

  return {
    amountInput,
    setAmount,
    setAmountInput,
    resetAmount,
    isTokenMode,
    setIsTokenMode,
    toggleDenomination,
    isStableBalanceActive: stableBalance.isActive,
    tokenIdentifier: stableBalance.isActive ? stableBalance.tokenIdentifier : null,
    tokenSymbol: config?.symbol ?? null,
    config,
    btcFiatRate,
    quickAmountScale,
    parseToSats,
    amountSats,
    tokenBalanceDisplay,
    formatSatsAsTokenDisplay,
    tokenSendAllBelowThreshold,
  };
}
