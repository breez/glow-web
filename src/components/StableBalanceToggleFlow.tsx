import React, { useState, useEffect, useCallback } from 'react';
import type { ConversionEstimate, FetchConversionLimitsRequest } from '@breeztech/breez-sdk-spark';
import { useSdkEvents, useWallet } from '../contexts/WalletContext';
import { useStableBalance } from '../contexts/StableBalanceContext';
import { useFiatData } from '../contexts/FiatDataContext';
import { CONVERSION_MAX_SECS, USDB_TICKER, USDB_TOKEN_IDENTIFIER } from '../constants/stableBalance';
import { getTokenBalance, fiatToSats, buildTokenDisplayConfig, type TokenDisplayConfig } from '../utils/tokenFormatting';
import { hasAcceptedStableDisclaimer, setStableDisclaimerAccepted } from '../services/settings';
import { logger, LogCategory } from '../services/logger';
import StableBalanceDisclaimer from './StableBalanceDisclaimer';
import { useLatest } from '../hooks/useLatest';
import StableBalanceFeeConfirm from './StableBalanceFeeConfirm';
import { useTranslation } from 'react-i18next';

type FlowStep = 'disclaimer' | 'estimating' | 'confirm' | 'executing' | 'notConverted';

interface StableBalanceToggleFlowProps {
  isOpen: boolean;
  direction: 'toToken' | 'toBitcoin';
  onComplete: () => void;
  onCancel: () => void;
  restorePrompt?: boolean;
}

const StableBalanceToggleFlow: React.FC<StableBalanceToggleFlowProps> = ({
  isOpen,
  direction,
  onComplete,
  onCancel,
  restorePrompt,
}) => {
  const { t } = useTranslation('critical');
  const wallet = useWallet();
  const subscribeToSdkEvents = useSdkEvents();
  const stableBalance = useStableBalance();
  const { refreshFiatData } = useFiatData();

  // Once the disclaimer is accepted, opens on the fee sheet's spinner: the
  // quote takes seconds to load, and the disclaimer must not show meanwhile.
  const [step, setStep] = useState<FlowStep>(() =>
    restorePrompt || !hasAcceptedStableDisclaimer() ? 'disclaimer' : 'estimating');
  const [conversionEstimate, setConversionEstimate] = useState<ConversionEstimate | null>(null);
  const [resolvedDisplayConfig, setResolvedDisplayConfig] = useState<TokenDisplayConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const startEstimation = useCallback(async () => {
    setError(null);
    setStep('estimating');

    // Only the switch to USD needs limits: switching back, prepare itself
    // refuses a balance under the minimum. Unknown limits gate nothing.
    const fetchLimits = async (request: FetchConversionLimitsRequest) => {
      if (direction !== 'toToken') return null;
      return wallet.fetchConversionLimits(request).catch((e) => {
        logger.warn(LogCategory.SDK, 'Failed to fetch conversion limits', {
          error: e instanceof Error ? e.message : String(e),
        });
        return null;
      });
    };

    try {
      // The rate sizes the conversion's minimum output below, so it is fetched
      // rather than read off the 60s refresh: a price move since the last tick
      // would size the request against a price that no longer holds.
      const [freshInfo, fiatData, metadataResult, fromBitcoinLimits, toBitcoinLimits] = await Promise.all([
        wallet.getInfo({}),
        refreshFiatData(),
        wallet.getTokensMetadata({ tokenIdentifiers: [USDB_TOKEN_IDENTIFIER] }),
        fetchLimits({ conversionType: { type: 'fromBitcoin' }, tokenIdentifier: USDB_TOKEN_IDENTIFIER }),
        fetchLimits({
          conversionType: { type: 'toBitcoin', fromTokenIdentifier: USDB_TOKEN_IDENTIFIER },
          tokenIdentifier: USDB_TOKEN_IDENTIFIER,
        }),
      ]);

      // Build display config from fresh data
      const metadata = metadataResult.tokensMetadata[0];
      const config = metadata ? buildTokenDisplayConfig(metadata, fiatData.fiatCurrencies) : null;
      if (config) setResolvedDisplayConfig(config);

      const tokenBal = getTokenBalance(freshInfo.tokenBalances, USDB_TOKEN_IDENTIFIER);
      const decimals = config?.decimals ?? 8;
      const fiatCurrencyId = config?.fiatCurrencyId ?? 'USD';
      const btcRate = fiatData.fiatRates.find(r => r.coin === fiatCurrencyId)?.value ?? 0;

      // Skip fee dialog if no source balance
      const hasBalance = direction === 'toToken'
        ? freshInfo.balanceSats > 0
        : (tokenBal !== null && tokenBal.balance > 0n);
      const underMinimum = BigInt(freshInfo.balanceSats) < (fromBitcoinLimits?.minFromAmount ?? 0n);

      if (!hasBalance || underMinimum) {
        setInfo(t('stableBalance.balanceTooLow'));
        setStep('confirm');
        return;
      }

      // Sizing needs the rate. Without one the fee is unknown, not the balance too low.
      if (btcRate <= 0) {
        setStep('confirm');
        return;
      }

      const receiveResponse = await wallet.receivePayment({
        paymentMethod: { type: 'sparkAddress' },
      });
      const sparkAddress = receiveResponse.paymentRequest;

      const conversionType = direction === 'toToken'
        ? { type: 'fromBitcoin' as const }
        : { type: 'toBitcoin' as const, fromTokenIdentifier: USDB_TOKEN_IDENTIFIER };

      // Compute amount: SDK treats amount as MinAmountOut for the conversion validator.
      // Use 90% of expected output to leave headroom for fees/slippage.
      let amount: bigint;
      const FEE_HEADROOM = 0.9;
      if (direction === 'toToken') {
        const btcValue = freshInfo.balanceSats / 100_000_000;
        const fiatValue = btcValue * btcRate * FEE_HEADROOM;
        amount = BigInt(Math.round(fiatValue * Math.pow(10, decimals)));
        // 90% of a balance just over the minimum falls short of it. Raise it to
        // the least the SDK converts, and the least that leaves USD it can
        // convert back.
        const leastOut = [
          fromBitcoinLimits?.minToAmount ?? 0n,
          (toBitcoinLimits?.minFromAmount ?? 0n) - (tokenBal?.balance ?? 0n),
        ].reduce((a, b) => (a > b ? a : b));
        if (amount < leastOut) amount = leastOut;
      } else {
        const fiatValue = Number(tokenBal?.balance ?? 0n) / Math.pow(10, decimals);
        amount = BigInt(fiatToSats(fiatValue * FEE_HEADROOM, btcRate));
      }

      // A balance too small to size rounds to zero: skip the fee dialog
      if (amount <= 0n) {
        setInfo(t('stableBalance.balanceTooLow'));
        setStep('confirm');
        return;
      }

      const prepareResponse = await wallet.prepareSendPayment({
        paymentRequest: { type: 'input', input: sparkAddress },
        amount,
        tokenIdentifier: direction === 'toToken' ? USDB_TOKEN_IDENTIFIER : undefined,
        conversionOptions: { conversionType },
      });

      // Prepare doesn't check the sats balance: a quote it can't fund is a
      // conversion the SDK won't make.
      const estimate = prepareResponse.conversionEstimate;
      if (direction === 'toToken' && estimate && estimate.amountIn > BigInt(freshInfo.balanceSats)) {
        setInfo(t('stableBalance.balanceTooLow'));
      } else if (estimate) {
        setConversionEstimate(estimate);
      }
      setStep('confirm');
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e);
      if (errorMsg.includes('below the minimum')) {
        setInfo(t('stableBalance.balanceTooLow'));
        setStep('confirm');
        return;
      }
      setStep('confirm');
    }
  }, [wallet, direction, refreshFiatData, t]);

  // Use refs so the isOpen effect snapshots the latest props/callbacks
  // without re-firing when they change mid-flow.
  const startEstimationRef = useLatest(startEstimation);

  // No reset-in-effect needed: parent (CollapsingWalletHeader) bumps
  // `toggleFlowSession` on every open and passes it as `key`, so each
  // open is a fresh mount with all useState at defaults. We only need to
  // start the quote on first mount when there is no disclaimer to show.
  useEffect(() => {
    if (!isOpen || step === 'disclaimer') return;
    startEstimationRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** One failure path for both ways in: say what did not happen, keep the
   *  sheet, let them try again. The provider's own wording goes to the log. */
  const showToggleFailure = useCallback((e: unknown) => {
    logger.error(LogCategory.SDK, 'Failed to toggle stable balance', {
      error: e instanceof Error ? e.message : String(e),
    });
    setError(
      direction === 'toToken'
        ? t('stableBalance.switchToUsdFailed')
        : t('stableBalance.switchToBtcFailed'),
    );
    setStep('confirm');
  }, [direction, t]);

  const executeToggle = useCallback(async () => {
    logger.debug(LogCategory.SDK, 'executeToggle: starting', { direction, hasEstimate: !!conversionEstimate });
    setStep('executing');
    let unsubscribe: (() => void) | undefined;
    try {
      // Snapshot current balance before toggling so we can detect an increase
      let balanceBefore = 0n;
      if (conversionEstimate) {
        const infoBefore = await wallet.getInfo({});
        if (direction === 'toToken') {
          const tokenBal = getTokenBalance(infoBefore.tokenBalances, USDB_TOKEN_IDENTIFIER);
          balanceBefore = tokenBal?.balance ?? 0n;
        } else {
          balanceBefore = BigInt(infoBefore.balanceSats);
        }
        logger.debug(LogCategory.SDK, 'executeToggle: balance before toggle', { balanceBefore: balanceBefore.toString() });
      }

      // The switch itself succeeds before the conversion runs, so a failure
      // here only arrives as an event. Switching resets the SDK's retry delay,
      // so the first attempt lands inside the poll below.
      let conversionFailed = false;
      const failedKind = direction === 'toToken' ? 'autoConvert' : 'deactivation';
      unsubscribe = subscribeToSdkEvents((event) => {
        if (event.type === 'stableBalanceConversionFailed' && event.conversion === failedKind) {
          conversionFailed = true;
        }
      });

      const ticker = direction === 'toToken' ? USDB_TICKER : null;
      logger.debug(LogCategory.SDK, 'executeToggle: calling toggleStableBalance', { ticker });
      await stableBalance.toggleStableBalance(ticker);
      logger.debug(LogCategory.SDK, 'executeToggle: toggleStableBalance returned');

      // If we had a conversion estimate, poll until the new-mode balance increases
      if (conversionEstimate) {
        logger.debug(LogCategory.SDK, 'executeToggle: starting balance poll');
        // One check a second.
        const maxAttempts = CONVERSION_MAX_SECS;
        for (let i = 0; i < maxAttempts; i++) {
          await new Promise(r => setTimeout(r, 1000));
          if (conversionFailed) {
            setStep('notConverted');
            return;
          }
          const info = await wallet.getInfo({});
          let currentBalance = 0n;
          if (direction === 'toToken') {
            const tokenBal = getTokenBalance(info.tokenBalances, USDB_TOKEN_IDENTIFIER);
            currentBalance = tokenBal?.balance ?? 0n;
          } else {
            currentBalance = BigInt(info.balanceSats);
          }
          logger.debug(LogCategory.SDK, `executeToggle: poll ${i + 1}/${maxAttempts}`, { currentBalance: currentBalance.toString(), balanceBefore: balanceBefore.toString() });
          if (currentBalance > balanceBefore) break;
        }
        logger.debug(LogCategory.SDK, 'executeToggle: poll finished');
      } else {
        logger.debug(LogCategory.SDK, 'executeToggle: no estimate, skipping poll');
      }

      logger.debug(LogCategory.SDK, 'executeToggle: calling onComplete');
      onComplete();
    } catch (e) {
      showToggleFailure(e);
    } finally {
      unsubscribe?.();
    }
  }, [direction, stableBalance, conversionEstimate, wallet, onComplete, showToggleFailure, subscribeToSdkEvents]);

  const handleDisclaimerAccept = useCallback(() => {
    setStableDisclaimerAccepted();
    // The restore prompt only turns the mode on. Sats that came back with the
    // restore are left to the SDK, which auto-converts them once they clear its
    // dynamic minimum: quoting a conversion here only ever offers to convert
    // change that is too small to convert, and then fails.
    if (restorePrompt) {
      void stableBalance.toggleStableBalance(USDB_TICKER).then(onComplete).catch(showToggleFailure);
      return;
    }
    startEstimation();
  }, [restorePrompt, stableBalance, onComplete, startEstimation, showToggleFailure]);

  const handleConfirm = useCallback(() => {
    executeToggle();
  }, [executeToggle]);

  if (!isOpen) return null;

  if (step === 'disclaimer') {
    return (
      <StableBalanceDisclaimer
        isOpen
        onAccept={handleDisclaimerAccept}
        onCancel={onCancel}
        {...(restorePrompt ? {
          title: t('stableBalance.restoreTitle'),
          description: t('stableBalance.restoreBody'),
        } : {})}
      />
    );
  }

  return (
    <StableBalanceFeeConfirm
      isOpen
      direction={direction}
      conversionEstimate={conversionEstimate}
      displayConfig={resolvedDisplayConfig ?? stableBalance.displayConfig}
      isEstimating={step === 'estimating'}
      isExecuting={step === 'executing'}
      notConverted={step === 'notConverted'}
      error={error}
      info={info}
      onConfirm={handleConfirm}
      onCancel={onCancel}
      onDone={onComplete}
    />
  );
};

export default StableBalanceToggleFlow;
