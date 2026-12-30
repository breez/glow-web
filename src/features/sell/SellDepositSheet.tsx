import React, { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { BreezSdk, PrepareSendPaymentResponse } from '@breeztech/breez-sdk-spark';
import { useTranslation } from 'react-i18next';
import { BottomSheetCard, BottomSheetContainer, DialogHeader, PrimaryButton, SecondaryButton } from '../../components/ui';
import { useSheetFullSnap, useSheetOwnsScroll } from '../../components/ui/sheets/BottomSheetCardContext';
import { AlertCard, SimpleAlert } from '../../components/AlertCard';
import { FeeBreakdownCard } from '../../components/FeeBreakdownCard';
import { FiatAmount } from '../../components/FiatAmount';
import { SatAmount } from '../../components/SatAmount';
import { SpinnerIcon } from '../../components/Icons';
import { useWallet } from '../../contexts/WalletContext';
import { useStableBalance } from '../../contexts/StableBalanceContext';
import { USDB_DECIMALS } from '../../constants/stableBalance';
import { formatTokenAmount } from '../../utils/tokenFormatting';
import { formatChainName, formatCrossChainAmount, formatReceiveAmount, truncateAddress } from '../../utils/crossChainFormat';
import { getProviderDisplayName } from '../../utils/paymentDescription';
import { formatError } from '../../utils/formatError';
import { sdkErrorKind } from '../../utils/sdkErrorKind';
import { logger, LogCategory } from '../../services/logger';
import ProcessingStep from '../send/steps/ProcessingStep';
import ResultStep from '../send/steps/ResultStep';
import { MoonpayHeaderIcon } from '../buy/MoonpayAmountStep';
import { needsNewAmount, sellErrorText } from './sellErrors';
import {
  type DepositSource,
  type SellDeposit,
  checkSale,
  depositState,
  forgetDeposit,
  keepDeposit,
  markDeposit,
  prepareSellDeposit,
  unmarkDeposit,
} from './moonpaySell';

type Step = 'preparing' | 'failed' | 'confirm' | 'sending' | 'result' | 'alreadySent' | 'maybeSent' | 'unknownSale';

interface Failure {
  title: string;
  body: string;
  canRetry: boolean;
}

/** The rate the SDK prices a sats deposit at, read fresh so the two agree. */
async function btcUsdRate(sdk: BreezSdk): Promise<number> {
  const rate = (await sdk.listFiatRates()).rates.find((r) => r.coin === 'USD')?.value;
  if (!rate) throw new Error('No BTC/USD rate');
  return rate;
}

/**
 * A step's body over its footer, capped in dvh like `UnclaimedDepositDetailsPage`:
 * a body taller than the cap scrolls, so the call to action never leaves the sheet.
 */
const SheetWithFooter: React.FC<{ footer: ReactNode; children: ReactNode }> = ({ footer, children }) => {
  const isSheetFull = useSheetFullSnap();
  useSheetOwnsScroll();
  return (
    <div className="flex flex-col" style={{ maxHeight: isSheetFull ? '85dvh' : '74dvh' }}>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-none touch-pan-y">{children}</div>
      <div className="shrink-0 pt-4">{footer}</div>
    </div>
  );
};

function initialStep(deposit: SellDeposit | null): Step {
  if (!deposit) return 'unknownSale';
  const state = depositState(deposit.transactionId);
  if (state === null) return 'preparing';
  return state === 'sent' ? 'alreadySent' : 'maybeSent';
}

interface SellDepositSheetProps {
  /** Null for a MoonPay return that names no USDC deposit. */
  deposit: SellDeposit | null;
  /** Opened from Sell rather than by MoonPay's return, so a new sale is offered beside it. */
  reopened?: boolean;
  onClose: () => void;
  /** Leaves this sale for a new one. */
  onStartNew: () => void;
}

/** Sends the USDC that completes a MoonPay sale, once. */
const SellDepositSheet: React.FC<SellDepositSheetProps> = ({ deposit, reopened = false, onClose, onStartNew }) => {
  const { t } = useTranslation(['critical', 'common']);
  const wallet = useWallet();
  const stableBalance = useStableBalance();
  const [step, setStep] = useState<Step>(() => initialStep(deposit));
  const [prepared, setPrepared] = useState<PrepareSendPaymentResponse | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [succeeded, setSucceeded] = useState(false);
  // Synchronous from the active label, unlike `isActive`, which waits on token metadata.
  const stableToken = stableBalance.tokenIdentifier;

  const failureFor = useCallback((e: unknown): Failure => (
    sdkErrorKind(e) === 'insufficientFunds'
      ? { title: t('send.insufficientFunds'), body: t('sell.addFunds', { amount: `${deposit?.amount} USDC` }), canRetry: true }
      : { title: t('common:sell.prepareFailedTitle'), body: sellErrorText(e, t('sell.prepareFailed')), canRetry: !needsNewAmount(e) }
  ), [t, deposit]);

  useEffect(() => {
    if (step !== 'preparing' || !deposit) return;
    let cancelled = false;
    (async () => {
      try {
        const sale = await checkSale(deposit);
        if (cancelled) return;
        if (sale !== 'waiting') {
          forgetDeposit(deposit.transactionId);
          setStep(sale === 'paid' ? 'alreadySent' : 'unknownSale');
          return;
        }
        keepDeposit(deposit);
        const source: DepositSource = stableToken
          ? { type: 'token', tokenIdentifier: stableToken, decimals: USDB_DECIMALS }
          : { type: 'sats', btcUsdRate: await btcUsdRate(wallet) };
        const response = await prepareSellDeposit(wallet, deposit, source);
        if (cancelled) return;
        setPrepared(response);
        setStep('confirm');
      } catch (e) {
        if (cancelled) return;
        logger.error(LogCategory.PAYMENT, 'Failed to prepare MoonPay deposit', { error: formatError(e) });
        setFailure(failureFor(e));
        setStep('failed');
      }
    })();
    return () => { cancelled = true; };
  }, [step, wallet, deposit, stableToken, failureFor]);

  const send = async () => {
    if (!prepared || !deposit) return;
    const method = prepared.paymentMethod;
    // An expired quote fails before anything moves, so it gets a fresh one
    // instead of spending the sale's single attempt.
    if (method.type === 'crossChainAddress' && Date.parse(method.expiresAt) <= Date.now()) {
      setStep('preparing');
      return;
    }
    if (depositState(deposit.transactionId)) {
      setStep((s) => (s === 'confirm' ? initialStep(deposit) : s));
      return;
    }
    setStep('sending');
    try {
      // Before sending: a deposit that may have left is never offered again.
      markDeposit(deposit.transactionId, 'tried');
      await wallet.sendPayment({ prepareResponse: prepared });
      markDeposit(deposit.transactionId, 'sent');
      setSucceeded(true);
    } catch (e) {
      logger.error(LogCategory.PAYMENT, 'MoonPay deposit failed', { error: formatError(e) });
      // The one failure that says nothing left, so the sale can still be paid.
      if (sdkErrorKind(e) === 'insufficientFunds') {
        unmarkDeposit(deposit.transactionId);
        setFailure(failureFor(e));
        setStep('failed');
        return;
      }
    }
    setStep('result');
  };

  const method = prepared?.paymentMethod;
  const quote = method?.type === 'crossChainAddress' ? method : null;
  // The quote's amountIn is in the token whenever the deposit spends one, but a
  // conversion to sats clears the token from the response.
  const spendsToken = !!(stableToken ?? prepared?.tokenIdentifier);
  const displayConfig = stableBalance.displayConfig;
  const newSaleButton = (
    <SecondaryButton onClick={onStartNew} className="w-full">
      {t('common:sell.startNew')}
    </SecondaryButton>
  );

  return (
    <BottomSheetContainer isOpen onClose={onClose} showBackdrop>
      <BottomSheetCard>
        <DialogHeader title={t('common:sell.completeTitle')} onClose={onClose} icon={<MoonpayHeaderIcon />} />

        {step === 'preparing' && (
          <div className="flex flex-col items-center justify-center py-12 space-y-3">
            <SpinnerIcon size="lg" className="text-spark-primary animate-spin" />
            <p className="text-sm text-spark-text-secondary">{t('common:send.crossChain.gettingQuote')}</p>
          </div>
        )}

        {step === 'failed' && (
          <SheetWithFooter
            footer={
              failure?.canRetry ? (
                <div className="space-y-3">
                  <PrimaryButton onClick={() => setStep('preparing')} className="w-full">
                    {t('common:actions.tryAgain')}
                  </PrimaryButton>
                  {newSaleButton}
                </div>
              ) : (
                <PrimaryButton onClick={onStartNew} className="w-full">
                  {t('common:sell.startNew')}
                </PrimaryButton>
              )
            }
          >
            <AlertCard variant="warning" title={failure?.title ?? ''}>
              {failure?.body}
            </AlertCard>
          </SheetWithFooter>
        )}

        {step === 'confirm' && prepared && quote && (
          <SheetWithFooter
            footer={
              <div className="space-y-3">
                <PrimaryButton onClick={send} className="w-full" data-testid="sell-deposit-send">
                  {t('common:sell.sendToMoonpay')}
                </PrimaryButton>
                {reopened && newSaleButton}
              </div>
            }
          >
            <div className="text-center py-4">
              <p className="text-spark-text-muted text-sm mb-2">{t('send.youAreSending')}</p>
              <span className="text-4xl font-mono font-bold text-spark-text-primary">
                {!spendsToken ? (
                  <SatAmount sats={Number(quote.amountIn)} />
                ) : displayConfig ? (
                  <span className="inline-flex items-center">
                    <span className="text-[0.8em] opacity-70 me-px">{displayConfig.symbol}</span>
                    <FiatAmount text={formatTokenAmount(quote.amountIn, displayConfig, { bare: true })} />
                  </span>
                ) : (
                  formatCrossChainAmount(quote.amountIn, USDB_DECIMALS)
                )}
              </span>
            </div>

            <FeeBreakdownCard
              useRawStrings
              items={[
                { label: t('common:send.lnurl.to'), value: 'MoonPay' },
                {
                  label: t('common:send.crossChain.receiving'),
                  value: `~${formatReceiveAmount(quote.estimatedOut, quote.route.decimals)} ${quote.route.asset}`,
                },
                { label: t('common:send.crossChain.chain'), value: formatChainName(quote.route.chain) },
                { label: t('common:send.crossChain.provider'), value: getProviderDisplayName(quote.route.provider) },
                { label: t('common:send.crossChain.address'), value: truncateAddress(quote.recipientAddress, 20) },
                {
                  label: t('common:send.crossChain.fee'),
                  value: `${formatCrossChainAmount(quote.feeAmount, quote.route.decimals)} ${quote.route.asset}`,
                },
              ]}
            />
          </SheetWithFooter>
        )}

        {step === 'sending' && <ProcessingStep />}

        {step === 'result' && (
          <ResultStep
            result={succeeded ? 'success' : 'unconfirmed'}
            error={succeeded ? null : t('sell.depositUnconfirmed')}
            description={t('common:sell.depositSentBody')}
            onClose={onClose}
          />
        )}

        {(step === 'alreadySent' || step === 'maybeSent' || step === 'unknownSale') && (
          <SheetWithFooter
            footer={
              <PrimaryButton onClick={onClose} className="w-full">
                {t('common:actions.done')}
              </PrimaryButton>
            }
          >
            <SimpleAlert variant={step === 'alreadySent' ? 'info' : 'warning'}>
              {step === 'alreadySent' && t('sell.depositAlreadySent')}
              {step === 'maybeSent' && t('sell.depositUnconfirmed')}
              {step === 'unknownSale' && t('sell.unknownSale')}
            </SimpleAlert>
          </SheetWithFooter>
        )}
      </BottomSheetCard>
    </BottomSheetContainer>
  );
};

export default SellDepositSheet;
