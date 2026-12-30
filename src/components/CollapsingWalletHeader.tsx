import React, { useMemo, useState, useCallback, useRef, useEffect, useSyncExternalStore } from 'react';
import type { GetInfoResponse, FiatCurrency } from '@breeztech/breez-sdk-spark';
import { safeAreaTop } from '../utils/safeAreaInsets';
import { getFiatSettings, subscribeFiatSettings, getDisplayFiatCurrency, setDisplayFiatCurrency, buyCopy, isBuyIconOnly } from '../services/settings';
import { formatWithSpaces } from '../utils/formatNumber';
import { currencySymbol as symbolFor } from '../utils/fiatDisplay';
import { SatAmount } from './SatAmount';
import { FiatAmount } from './FiatAmount';
import { useAnimatedNumber } from '../hooks/useAnimatedNumber';
import { MenuIcon, AlertTriangleIcon, CurrencyIcon, CashAppIcon, SwapVerticalIcon, ChevronRightIcon } from './Icons';
import { useStableBalance } from '../contexts/StableBalanceContext';
import { useFiatData } from '../contexts/FiatDataContext';
import { getTokenBalance, formatTokenAmount, formatFiat, buildTokenDisplayConfig } from '../utils/tokenFormatting';
import { USDB_TOKEN_IDENTIFIER } from '../constants/stableBalance';
import StableBalanceToggleFlow from './StableBalanceToggleFlow';
import ConversionFailureSheet from './ConversionFailureSheet';
import { useRestoreStableBalancePrompt } from '../hooks/useRestoreStableBalancePrompt';
import { useTranslation } from 'react-i18next';

// Module-level flag: once the balance count-up has played, skip it on remount.
// Resets on full page reload.
let hasPlayedInitialAnimation = false;

interface CollapsingWalletHeaderProps {
  walletInfo: GetInfoResponse | null;
  scrollProgress: number;
  onOpenMenu: () => void;
  onOpenBuyBitcoin?: () => void;
  onOpenSell?: () => void;
  isSyncing?: boolean;
  refreshWalletData?: () => Promise<boolean>;
  hasRejectedDeposits?: boolean;
  onOpenGetRefund?: () => void;
}

const CollapsingWalletHeader: React.FC<CollapsingWalletHeaderProps> = ({
  walletInfo,
  scrollProgress,
  onOpenMenu,
  onOpenBuyBitcoin,
  onOpenSell,
  isSyncing,
  refreshWalletData,
  hasRejectedDeposits,
  onOpenGetRefund,
}) => {
  const { t, i18n } = useTranslation('common');
  const { fiatRates, fiatCurrencies } = useFiatData();
  const stableBalance = useStableBalance();
  // Persisted rather than a plain index: the receive amount input reads the
  // same value so it denominates in whatever the balance is showing.
  const [activeFiatId, setActiveFiatId] = useState<string>(getDisplayFiatCurrency);
  // User-driven open. session is bumped on every tap so the dialog
  // remounts with fresh state via key-based remount (no reset effect).
  const [userToggle, setUserToggle] = useState<{
    direction: 'toToken' | 'toBitcoin';
    session: number;
  } | null>(null);

  // One-shot latch for the restore-prompt auto-open. Set true on the
  // false→true edge of `restorePrompt.shouldPrompt` and cleared only on
  // dismiss, so the dialog doesn't auto-close if shouldPrompt later
  // becomes false (e.g. after token metadata loads and isActive flips).
  const [autoOpened, setAutoOpened] = useState(false);

  const restorePrompt = useRestoreStableBalancePrompt({
    isSyncing: !!isSyncing,
    walletInfo,
    isStableBalanceActive: stableBalance.isActive,
  });

  const conversionFailure = stableBalance.conversionFailure;
  const [isFailureSheetOpen, setIsFailureSheetOpen] = useState(false);
  if (isFailureSheetOpen && !conversionFailure) {
    setIsFailureSheetOpen(false);
  }

  // A failed switch back to BTC leaves the USD in place on purpose, and the
  // line under the balance already accounts for it.
  const shouldAutoPrompt = restorePrompt.shouldPrompt && conversionFailure?.kind !== 'deactivation';

  // Adjust state on prop change (React docs pattern): latch the auto-open
  // when shouldPrompt rises, without using an effect.
  const [prevShouldPrompt, setPrevShouldPrompt] = useState(shouldAutoPrompt);
  if (prevShouldPrompt !== shouldAutoPrompt) {
    setPrevShouldPrompt(shouldAutoPrompt);
    if (shouldAutoPrompt && !userToggle && !autoOpened) {
      setAutoOpened(true);
    }
  }

  // userToggle wins over restorePrompt (user already saw the pill).
  const isOpen = userToggle !== null || autoOpened;
  const direction: 'toToken' | 'toBitcoin' = userToggle?.direction ?? 'toToken';
  const dialogKey = userToggle ? `user-${userToggle.session}` : 'restore';

  const handleSuffixTap = useCallback(() => {
    if (stableBalance.isToggling) return;
    setUserToggle((prev) => ({
      direction: stableBalance.isActive ? 'toBitcoin' : 'toToken',
      session: (prev?.session ?? 0) + 1,
    }));
  }, [stableBalance]);

  // Every close answers for the USD held right now: dismissing the prompt, or
  // switching modes, whose conversion back to sats may still be running. Only
  // USD beyond that balance prompts again.
  const closeToggleFlow = useCallback(() => {
    restorePrompt.markPrompted();
    setUserToggle(null);
    setAutoOpened(false);
  }, [restorePrompt]);

  // Build lookup maps for O(1) access (js-index-maps optimization)
  const ratesMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const rate of fiatRates) {
      map.set(rate.coin, rate.value);
    }
    return map;
  }, [fiatRates]);

  const currenciesMap = useMemo(() => {
    const map = new Map<string, FiatCurrency>();
    for (const currency of fiatCurrencies) {
      map.set(currency.id, currency);
    }
    return map;
  }, [fiatCurrencies]);

  // Get selected currency metadata (without values - those are computed from animatedBalance)
  // The selection lives in storage, so the memo below needs a dependency that moves when it does.
  const fiatSelection = useSyncExternalStore(subscribeFiatSettings, () => getFiatSettings().selectedCurrencies.join(','));
  const fiatCurrencyInfo = useMemo(() => {
    const settings = getFiatSettings();
    const result: Array<{
      currencyId: string;
      symbol: string;
      rate: number;
      fractionSize: number;
    }> = [];

    for (const currencyId of settings.selectedCurrencies) {
      const rateValue = ratesMap.get(currencyId);
      const currency = currenciesMap.get(currencyId);

      if (rateValue === undefined || !currency) continue;

      result.push({
        currencyId,
        symbol: symbolFor(currencyId, i18n.language, currency.info.symbol?.grapheme),
        rate: rateValue,
        fractionSize: currency.info.fractionSize ?? 2,
      });
    }

    return result;
  }, [ratesMap, currenciesMap, fiatSelection, i18n.language]);

  // Falls back to the first entry when the stored currency isn't in the list
  // (rate missing, or the user removed it in Settings).
  const activeFiatIndex = Math.max(0, fiatCurrencyInfo.findIndex(c => c.currencyId === activeFiatId));

  // Cycle through fiat currencies on tap
  const handleFiatTap = useCallback(() => {
    if (fiatCurrencyInfo.length > 1) {
      const next = fiatCurrencyInfo[(activeFiatIndex + 1) % fiatCurrencyInfo.length];
      setActiveFiatId(next.currencyId);
      setDisplayFiatCurrency(next.currencyId);
    }
  }, [fiatCurrencyInfo, activeFiatIndex]);

  // Compute balances
  const btcBalanceSat = walletInfo?.balanceSats || 0;

  const tokenBalanceInfo =
    stableBalance.isActive && walletInfo?.tokenBalances && stableBalance.tokenIdentifier
      ? getTokenBalance(walletInfo.tokenBalances, stableBalance.tokenIdentifier)
      : null;

  const tokenBalanceRaw = tokenBalanceInfo ? Number(tokenBalanceInfo.balance) : 0;

  // Primary balance for animation (token base units or sats)
  const primaryBalance = stableBalance.isActive ? tokenBalanceRaw : btcBalanceSat;

  // Track when both balance and secondary data are ready to trigger synced animation
  const hasSecondaryData = stableBalance.isActive
    ? true
    : fiatCurrencyInfo.length > 0;
  // activeLabel is cache-seeded but displayConfig loads async, so a stable
  // balance shows sats for the first frames. Arming the one-shot there spends
  // it on the wrong balance and the token amount never animates.
  const stableBalanceLoading = !!stableBalance.activeLabel && !stableBalance.isActive;
  const skipAnimation = hasPlayedInitialAnimation;
  const [animationReady, setAnimationReady] = useState(skipAnimation);
  const hasTriggeredAnimation = useRef(skipAnimation);

  useEffect(() => {
    // Start animation only when BOTH balance and secondary data are available
    if (primaryBalance > 0 && hasSecondaryData && !stableBalanceLoading && !hasTriggeredAnimation.current) {
      hasTriggeredAnimation.current = true;
      hasPlayedInitialAnimation = true;
      setAnimationReady(true);
    }
  }, [primaryBalance, hasSecondaryData, stableBalanceLoading]);

  // Timeout fallback: if secondary data doesn't load within 2s, animate balance anyway
  useEffect(() => {
    if (primaryBalance > 0 && !stableBalanceLoading && !hasTriggeredAnimation.current) {
      const timeout = setTimeout(() => {
        if (!hasTriggeredAnimation.current) {
          hasTriggeredAnimation.current = true;
          hasPlayedInitialAnimation = true;
          setAnimationReady(true);
        }
      }, 2000);
      return () => clearTimeout(timeout);
    }
  }, [primaryBalance, stableBalanceLoading]);

  // Only animate from 80% when both are ready; otherwise show full value
  // On return visits, skip the count-up effect (no initialStartPercent)
  const animatedBalance = useAnimatedNumber(
    animationReady ? primaryBalance : 0,
    skipAnimation ? {} : { initialStartPercent: 0.8 }
  );

  // Display: if animation started, use animated value; otherwise use actual balance
  const displayBalance = animationReady ? animatedBalance : primaryBalance;

  // Calculate current fiat value from display balance (so both animate together)
  // Used only in non-stable-balance mode
  const currentFiat = useMemo(() => {
    if (stableBalance.isActive) return null;
    if (!hasSecondaryData || btcBalanceSat === 0) return null;

    const info = fiatCurrencyInfo[activeFiatIndex % fiatCurrencyInfo.length];
    const btcValue = displayBalance / 100000000;
    const fiatValue = btcValue * info.rate;

    return {
      ...info,
      text: formatFiat(fiatValue.toFixed(info.fractionSize), info.symbol, info.currencyId),
    };
  }, [stableBalance.isActive, fiatCurrencyInfo, activeFiatIndex, displayBalance, btcBalanceSat, hasSecondaryData]);

  // Stable balance secondary line. Sats only: the "change" label renders beside
  // the amount rather than inside it, so it keeps a normal word space.
  const stableSecondarySats = useMemo(() => {
    if (!stableBalance.isActive) return null;
    return btcBalanceSat > 0 ? btcBalanceSat : null;
  }, [stableBalance.isActive, btcBalanceSat]);

  // Bare: the symbol hangs to the left of the figure. Sats use a regular space so
  // the .balance-display word-spacing can tighten groups in JetBrains Mono.
  const formattedPrimaryBalance = useMemo(() => {
    if (stableBalance.isActive && stableBalance.displayConfig) {
      return formatTokenAmount(BigInt(displayBalance), stableBalance.displayConfig, { bare: true });
    }
    return formatWithSpaces(displayBalance);
  }, [stableBalance.isActive, stableBalance.displayConfig, displayBalance]);

  // Currency symbol to show before the balance (₿ for sats, $ etc. for stable)
  const currencySymbol = stableBalance.isActive && stableBalance.displayConfig?.symbol
    ? stableBalance.displayConfig.symbol
    : '₿';

  // BTC mode has no stable display config, so USD a failed switch back left
  // behind is formatted from the token's own metadata.
  const unconvertedAmount = useMemo<React.ReactNode>(() => {
    if (!conversionFailure) return null;
    if (conversionFailure.kind !== 'deactivation') return <SatAmount sats={Number(conversionFailure.amount)} />;
    const usd = walletInfo && getTokenBalance(walletInfo.tokenBalances, USDB_TOKEN_IDENTIFIER);
    if (!usd) return null;
    return <FiatAmount text={formatTokenAmount(conversionFailure.amount, buildTokenDisplayConfig(usd.metadata, fiatCurrencies))} />;
  }, [conversionFailure, walletInfo, fiatCurrencies]);

  if (!walletInfo) return null;

  const balanceSuffix = stableBalance.isActive ? 'USD' : 'sats';

  // Hide the fiat secondary line while stable balance config is still loading
  const hasSecondaryLine = stableBalance.isActive ? !!stableSecondarySats : (!stableBalanceLoading && !!currentFiat);

  return (
  <>
    <div className="relative overflow-hidden transition-all duration-200">
      {/* Glassmorphism background - extends into safe area */}
      <div
        className="absolute inset-0 bg-spark-surface/80 backdrop-blur-xl border-b border-spark-border"
        style={{
          top: 'calc(-1 * env(safe-area-inset-top, 0px))',
        }}
      />

      {/* Strong glow effect behind balance - extends into safe area */}
      <div
        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[350px] h-[200px] pointer-events-none transition-opacity duration-300"
        style={{
          opacity: 1 - scrollProgress * 0.7,
          marginTop: 'calc(-0.5 * env(safe-area-inset-top, 0px))',
        }}
      >
        <div className="absolute inset-0 bg-gradient-radial from-spark-primary/30 via-spark-primary/15 to-transparent blur-3xl" />
        <div className="absolute inset-4 bg-gradient-radial from-spark-primary-light/20 to-transparent blur-2xl" />
      </div>

      {/* Header content - padded below safe area. safeAreaTop resolves
          to a fixed 0.5rem gap on Android native (where env() is
          unreliable) and to env(safe-area-inset-top) on iOS / web. */}
      <div
        className="inset-safe-x relative z-10 px-4 pb-2"
        style={{ paddingTop: safeAreaTop }}
      >
        {/* Top bar with menu and network. Fixed h-14 (56dp) matches the
            Material toolbar height used by SlideInPage and PageLayout so
            the menu/back buttons land at the same screen y coordinate on
            every screen. */}
        <div className="h-14 flex items-center justify-between mb-4">
          {/* Menu button */}
          <button
            onClick={onOpenMenu}
            className="shrink-0 p-2 -ms-2 text-spark-text-secondary hover:text-spark-text-primary transition-colors rounded-xl hover:bg-white/5"
            aria-label={t('a11y.openMenu')}
            data-testid="menu-button"
          >
            <MenuIcon size="lg" />
          </button>

          {/* Action buttons */}
          <div className="flex items-center gap-2 min-w-0">
            {/* Rejected deposits warning */}
            {hasRejectedDeposits && onOpenGetRefund && (
              <button
                type="button"
                onClick={onOpenGetRefund}
                aria-label={t('header.refund')}
                className="flex flex-wrap justify-center content-start gap-x-1 min-w-9 h-9 px-3 overflow-hidden rounded-xl text-spark-warning border border-spark-warning/20 hover:border-spark-warning/40 hover:bg-spark-warning/5 transition-colors text-xs font-medium"
              >
                {/* Each part is as tall as the pill, so a label that doesn't
                    fit beside the icon wraps out of sight instead of pushing
                    Buy and Sell off a narrow screen. */}
                <span className="flex items-center h-full"><AlertTriangleIcon size="xs" /></span>
                <span className="flex items-center h-full whitespace-nowrap">{t('header.refund')}</span>
              </button>
            )}
            {/* Buy Bitcoin */}
            {onOpenBuyBitcoin && (
              <button
                type="button"
                aria-label={buyCopy(t('header.buy'))}
                className={`shrink-0 flex items-center justify-center gap-1.5 h-9 rounded-xl transition-colors text-sm font-medium ${
                  isBuyIconOnly()
                    ? 'w-9 bg-[#00D632] hover:bg-[#00bf2d] border border-black/15 hover:border-black/25'
                    : 'px-3 text-spark-text-secondary hover:text-spark-text-primary border border-white/10 hover:border-white/20 hover:bg-white/5'
                }`}
                onClick={onOpenBuyBitcoin}
              >
                {isBuyIconOnly() ? (
                  // Cash App's mark with its tile knocked out: the button is
                  // already Cash App's green, so drawing the tile again would
                  // stack a second square on top of it.
                  <CashAppIcon size="lg" className="text-transparent" />
                ) : (
                  <CurrencyIcon size="sm" />
                )}
                {!isBuyIconOnly() && <span>{buyCopy(t('header.buy'))}</span>}
              </button>
            )}
            {onOpenSell && (
              <button
                type="button"
                className="shrink-0 flex items-center justify-center h-9 px-3 rounded-xl transition-colors text-sm font-medium text-spark-text-secondary hover:text-spark-text-primary border border-white/10 hover:border-white/20 hover:bg-white/5"
                onClick={onOpenSell}
                data-testid="sell-button"
              >
                {t('header.sell')}
              </button>
            )}
          </div>
        </div>

        {/* Balance display */}
        <div className="text-center">
          {/* Label — fixed height with cross-fade to prevent layout shift */}
          <div className="relative h-4 mb-1 flex items-center justify-center">
            <span
              className={`absolute text-spark-text-muted text-xs font-display font-medium tracking-widest uppercase transition-opacity duration-300 inline-flex items-center gap-1.5 ${
                isSyncing ? 'opacity-100' : 'opacity-0'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-spark-primary animate-pulse" />
              {t('header.syncing')}
            </span>
            {/* inline-flex + items-center keeps the suffix pill on the
                same vertical axis as the BALANCE text (inline baseline
                alignment sat the pill visibly lower, #300). */}
            <span
              className={`absolute inline-flex items-center text-spark-text-muted text-xs font-display font-medium tracking-widest uppercase transition-opacity duration-300 ${
                isSyncing ? 'opacity-0' : 'opacity-100'
              }`}
            >
              {t('labels.balance')}
              {/* Amber chip + swap glyph so the suffix reads as a
                  currency-switch control, not part of the label (#300).
                  Hover never fires on touch; active: is the mobile
                  feedback path. Chip uses tighter tracking than the
                  label so it stays compact and button-like. */}
              <button
                type="button"
                onClick={handleSuffixTap}
                disabled={stableBalance.isToggling}
                aria-label={t('a11y.switchBalance', { currency: stableBalance.isActive ? t('header.bitcoin') : 'USD' })}
                className="group inline-flex items-center cursor-pointer transition-colors disabled:opacity-50 font-display text-xs font-medium uppercase"
              >
                <span className="mx-1.5 tracking-widest">·</span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full tracking-wide text-spark-text-primary bg-white/10 border border-white/25 hover:bg-white/15 active:bg-white/20 active:scale-95 transition-all">
                  <SwapVerticalIcon size="xs" className="w-2.5 h-2.5 transition-transform duration-300 group-active:rotate-180" />
                  {balanceSuffix}
                </span>
              </button>
            </span>
          </div>

          {/* Main balance. Left to right in every language, so the symbol hangs on the left: where Hebrew and Arabic readers expect it too. */}
          <div
            dir="ltr"
            className="relative inline-block text-center"
            data-testid="wallet-balance"
          >
            <span className="balance-display">
              {formattedPrimaryBalance}
            </span>
            {displayBalance > 0 && <span className="absolute end-full top-1/2 -translate-y-1/2 me-0.5 text-3xl text-spark-text-secondary opacity-70 font-mono">{currencySymbol}</span>}
          </div>

          {/* Secondary line - fiat value or BTC as fiat equivalent */}
          <div
            className={`mt-2 flex items-center justify-center gap-3 transition-opacity duration-200 ${
              hasSecondaryLine ? 'opacity-100' : 'opacity-0'
            } ${!stableBalance.isActive && fiatCurrencyInfo.length > 1 ? 'cursor-pointer' : ''}`}
            onClick={!stableBalance.isActive && fiatCurrencyInfo.length > 1 ? handleFiatTap : undefined}
          >
            <span className="w-6 h-0.5 bg-spark-primary rtl:-scale-x-100" style={{
              maskImage: 'linear-gradient(to right, transparent, black)',
              WebkitMaskImage: 'linear-gradient(to right, transparent, black)'
            }} />
            <span className="text-spark-text-secondary text-sm font-mono">
              {stableBalance.isActive ? (
                stableSecondarySats ? (
                  <span className="inline-flex items-center">
                    <SatAmount sats={stableSecondarySats} />
                    <span className="ms-1">{t('wallet.change')}</span>
                  </span>
                ) : (
                  <span className="invisible">$0.00</span>
                )
              ) : currentFiat ? (
                <FiatAmount text={currentFiat.text} />
              ) : (
                <span className="invisible">$0.00</span>
              )}
            </span>
            <span className="w-6 h-0.5 bg-spark-primary rtl:-scale-x-100" style={{
              maskImage: 'linear-gradient(to left, transparent, black)',
              WebkitMaskImage: 'linear-gradient(to left, transparent, black)'
            }} />
          </div>

          {conversionFailure && unconvertedAmount && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setIsFailureSheetOpen(true)}
                className="min-h-11 inline-flex flex-col items-center justify-center gap-1 px-2 font-mono text-sm text-spark-text-secondary"
              >
                {/* In USD mode the line above already shows these sats. */}
                {conversionFailure.kind === 'deactivation' && <span>{unconvertedAmount}</span>}
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-sm bg-spark-primary/15 text-spark-primary font-sans text-[10px] font-medium uppercase">
                  {t('stableBalance.notConverted')}
                  <ChevronRightIcon size="xs" className="w-2.5 h-2.5" />
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Bottom spacing */}
        <div className="h-4" />
      </div>

    </div>

    <StableBalanceToggleFlow
      key={dialogKey}
      isOpen={isOpen}
      direction={direction}
      restorePrompt={autoOpened}
      onComplete={() => {
        refreshWalletData?.();
        closeToggleFlow();
      }}
      onCancel={closeToggleFlow}
    />

    {/* Mounted while there is a failure, not only while open, so closing slides it down. */}
    {conversionFailure && unconvertedAmount && (
      <ConversionFailureSheet
        isOpen={isFailureSheetOpen}
        onClose={() => setIsFailureSheetOpen(false)}
        failure={conversionFailure}
        amount={unconvertedAmount}
      />
    )}
  </>
  );
};

export default CollapsingWalletHeader;
