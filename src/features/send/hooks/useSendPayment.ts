import { useState, useCallback, useMemo } from 'react';
import type { PrepareSendPaymentResponse, FeePolicy, SendPaymentOptions, SdkEvent, ConversionOptions, InputType, Bolt11InvoiceDetails } from '@breeztech/breez-sdk-spark';
import type { SendInput } from '@/types/domain';
import { useWallet, useWalletInfo } from '../../../contexts/WalletContext';
import { useStableBalance } from '../../../contexts/StableBalanceContext';
import { getTokenBalance } from '../../../utils/tokenFormatting';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';
import { destinationErrorMessage } from '@/utils/destinationAddress';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import { isNetworkError, PaymentNotSentError, settleSendError, UnconfirmedPaymentError } from '../confirmSend';

/** The destination string inside a parsed input, or null for the types that
 *  are paid through their own workflow rather than a prepared destination. */
function bareDestination(parsed: InputType): string | null {
  switch (parsed.type) {
    case 'bolt11Invoice':
      return parsed.invoice.bolt11;
    case 'bitcoinAddress':
    case 'sparkAddress':
      return parsed.address;
    default:
      return null;
  }
}

/** A pre-check that stops an expired invoice before the user enters an amount. */
function isExpired(invoice: Bolt11InvoiceDetails): boolean {
  return Math.floor(Date.now() / 1000) > invoice.timestamp + invoice.expiry;
}

/** The parser's refusals of an LNURL-auth code (LUD-04), as opposed to input
 *  that is not a destination at all. */
const BAD_LOGIN_CODE = /lnurl (missing|contains invalid) k1|lnurl contains unsupported action/;

/** Resolved per call: the module loads before i18next has a language. */
const alreadyPaid = (): string => i18n.t('critical:send.alreadyPaid');

/** The Spark operators' refusal of a second send to a payment hash: the
 *  invoice was already paid. The SDK accepts it at prepare, so only the send
 *  reports it. Matches the gRPC status, which is stable, not its message. */
const ALREADY_EXISTS = /status: AlreadyExists/;

/** Resolved per call, for the same reason as alreadyPaid. */
const invoiceExpired = (): string => i18n.t('critical:send.invoiceExpired');

/** The SDK's refusal of an invoice past its expiry. It checks at prepare and
 *  again at send, and an invoice can expire after the parse-time check. */
const EXPIRED = /Invoice has expired/;

/** The SDK's refusal to convert at a price that moved past the slippage since
 *  prepare. It comes before anything is spent. Its message counts in token base
 *  units, so it is not one to show. */
const PRICE_MOVED = /conversion price moved/;

/** Leaf selection gives up while leaves are reserved but still counted in the
 *  balance: after a reload cuts a leaf swap short, the SDK holds them for up to
 *  five minutes before releasing them. */
const BALANCE_SETTLING = /Failed to select leaves/;

export type SendStep ='input' | 'amount' | 'workflow' | 'processing' | 'result';
export type ProcessingPhase = 'sending' | 'converting';
export type PaymentResult = 'success' | 'failure' | 'unconfirmed';

export interface UseSendPaymentReturn {
  // State
  currentStep: SendStep;
  paymentInput: SendInput | null;
  amount: string;
  error: string | null;
  isLoading: boolean;
  prepareResponse: PrepareSendPaymentResponse | null;
  paymentResult: PaymentResult | null;
  balanceSats: number | undefined;
  tokenBalance: bigint | undefined;
  feesIncluded: boolean;
  processingPhase: ProcessingPhase;
  /** True when the destination carried its own amount (a BIP21 `amount` or a
   *  bolt11's embedded amount), so the amount step was skipped. Lets the confirm
   *  step send "back" to input instead of the amount step the user never saw. */
  amountFixed: boolean;
  tokenIdentifier: string | null;
  // Actions
  clearError: () => void;
  reset: () => void;
  processInput: (input?: string | null) => Promise<void>;
  onAmountNext: (amount: bigint, includeFees?: boolean, tokenIdentifier?: string, conversionOptions?: ConversionOptions) => Promise<void>;
  handleSend: (options?: SendPaymentOptions) => Promise<void>;
  handleRun: (runner: () => Promise<void>, hasConversion?: boolean) => Promise<void>;
  setCurrentStep: (step: SendStep) => void;
  backToAmount: () => void;
}

export function useSendPayment(): UseSendPaymentReturn {
  const { t } = useTranslation('critical');
  const wallet = useWallet();
  const walletInfo = useWalletInfo();
  const stableBalance = useStableBalance();

  const [currentStep, setCurrentStep] = useState<SendStep>('input');
  const [paymentInput, setPaymentInput] = useState<SendInput | null>(null);
  const [amount, setAmount] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [prepareResponse, setPrepareResponse] = useState<PrepareSendPaymentResponse | null>(null);
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(null);
  const [feesIncluded, setFeesIncluded] = useState(false);
  const [processingPhase, setProcessingPhase] = useState<ProcessingPhase>('sending');
  const [amountFixed, setAmountFixed] = useState(false);
  const [tokenIdentifier, setTokenIdentifier] = useState<string | null>(null);

  // Balance is read live from the wallet info context, which is auto-refreshed
  // by useBreezSdk on `synced`/`paymentSucceeded`/`claimedDeposits` events. We
  // don't snapshot it locally — that was the bug that caused validation to use
  // a stale balance after auto-conversion completed mid-flow.
  const balanceSats = walletInfo?.balanceSats;
  const tokenBalance = useMemo<bigint | undefined>(() => {
    if (!walletInfo?.tokenBalances) return undefined;
    if (!stableBalance.isActive || !stableBalance.tokenIdentifier) return undefined;
    const tb = getTokenBalance(walletInfo.tokenBalances, stableBalance.tokenIdentifier);
    return tb ? tb.balance : 0n;
  }, [walletInfo, stableBalance.isActive, stableBalance.tokenIdentifier]);

  const prepareSend = useCallback(async (
    paymentRequest: string,
    amount: bigint,
    feePolicy?: FeePolicy,
    tokenIdentifier?: string,
    conversionOptions?: ConversionOptions,
    // Step to return to if prepare fails. Defaults to the amount step; the
    // fixed-amount path skips amount entry and passes 'workflow' so the error
    // surfaces on the confirm step (with the send action disabled) instead.
    errorStep: SendStep = 'amount',
  ) => {
    if (amount <= 0n) {
      setError(t('send.invalidAmount'));
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const response = await wallet.prepareSendPayment({
        paymentRequest: { type: 'input', input: paymentRequest },
        amount,
        feePolicy,
        tokenIdentifier,
        conversionOptions,
      });
      setPrepareResponse(response);
      setCurrentStep('workflow');
    } catch (err) {
      logger.error(LogCategory.PAYMENT, 'Failed to prepare payment', { error: formatError(err) });
      const message = err instanceof Error ? err.message : 'Unknown error';
      const expired = EXPIRED.test(message);
      setError(
        expired
          ? invoiceExpired()
          : BALANCE_SETTLING.test(message)
            ? t('critical:send.balanceSettling')
            : isNetworkError(err)
              ? t('common:send.networkError')
              : t('common:send.prepareFailedWith', { error: message }),
      );
      // Clear any stale response so the confirm step renders its prepare-failed
      // fallback (error + disabled send) instead of an old success render.
      setPrepareResponse(null);
      // Nothing on the amount or confirm step can fix an expired invoice.
      setCurrentStep(expired ? 'input' : errorStep);
    } finally {
      setIsLoading(false);
    }
  }, [wallet, t]);

  const processInput = useCallback(async (input: string | null = null) => {
    const currentInput = (input || paymentInput?.rawInput)?.trim();
    if (!currentInput) {
      setError(t('common:send.noDestination'));
      return;
    }

    setIsLoading(true);
    setError(null);
    // Re-evaluating a destination from scratch: drop the amount, fee choice, and
    // prepare response from any previous attempt so a re-submitted input (e.g. the
    // same URI with its amount removed) doesn't carry the old values forward.
    setAmount('');
    setFeesIncluded(false);
    setAmountFixed(false);
    setPrepareResponse(null);

    try {
      const parseResult = await wallet.parse(currentInput);

      // Unwrap a BIP21 URI (bitcoin:<addr>?amount=&label=) to its underlying
      // payment method. The URI amount (sats) is used as the exact send amount.
      let effective = parseResult;
      let prefillAmountSat: number | undefined;
      if (parseResult.type === 'bip21') {
        // Parser order is not a preference (the address always comes first).
        // Lightning wins, and Bolt11Workflow still settles it over Spark when
        // the invoice allows. A bare Spark address ranks last, below on-chain,
        // since Glow does not surface Spark to users.
        const method = (['bolt11Invoice', 'bitcoinAddress', 'sparkAddress'] as const)
          .map((type) => parseResult.paymentMethods.find((m) => m.type === type))
          .find(Boolean);
        if (!method) {
          setError(t('send.invalidDestination'));
          setCurrentStep('input');
          return;
        }
        effective = method;
        prefillAmountSat = parseResult.amountSat;
      }

      // A BIP21 with an expired invoice stops here too, rather than paying its address.
      if (effective.type === 'bolt11Invoice' && isExpired(effective)) {
        setError(invoiceExpired());
        setCurrentStep('input');
        return;
      }

      // prepareSendPayment gets the bare destination the parser resolved, never
      // the text it came in. The SDK parses what it is handed but then decodes
      // the invoice from that same string, so a wrapper the parser accepts (a
      // BIP21 URI, or the `lightning:` prefix a QR code carries) reaches the
      // decoder and fails there (breez/glow-app#168). `rawInput` keeps the original text so
      // the input field still shows it on back-navigation.
      const paymentRequest = bareDestination(effective) ?? currentInput;

      const parsed: SendInput = { rawInput: currentInput, paymentRequest, parsedInput: effective };
      setPaymentInput(parsed);

      // A fixed amount is always denominated in sats and must be paid exactly: a
      // bolt11 invoice's embedded amount, or a BIP21 `amount` parameter. Prepare
      // directly with that sats amount and skip amount entry (the same flow used for
      // amount-bearing bolt11 invoices). This also avoids the amount step's
      // stable-balance token denomination, where a sats prefill would be read as a
      // fiat value; the SDK applies any active stable-balance conversion to fund the
      // exact sats output.
      const invoiceSats =
        effective.type === 'bolt11Invoice' && effective.amountMsat && effective.amountMsat > 0
          ? Math.ceil(effective.amountMsat / 1000)
          : undefined;
      const fixedSats =
        invoiceSats ?? (prefillAmountSat && prefillAmountSat > 0 ? prefillAmountSat : undefined);
      const isPayableAmountType =
        effective.type === 'bolt11Invoice' ||
        effective.type === 'bitcoinAddress' ||
        effective.type === 'sparkAddress';

      if (isPayableAmountType && fixedSats !== undefined) {
        setAmountFixed(true);
        setAmount(String(fixedSats));
        await prepareSend(paymentRequest, BigInt(fixedSats), undefined, undefined, undefined, 'workflow');
      } else if (isPayableAmountType) {
        setAmountFixed(false);
        setCurrentStep('amount');
      } else if (effective.type === 'crossChainAddress') {
        setCurrentStep('amount');
      } else if (
        effective.type === 'lnurlPay' ||
        effective.type === 'lightningAddress' ||
        effective.type === 'lnurlAuth' ||
        effective.type === 'lnurlWithdraw'
      ) {
        setCurrentStep('workflow');
      } else {
        setError(t('send.invalidDestination'));
        setCurrentStep('input');
      }
    } catch (err) {
      logger.warn(LogCategory.PAYMENT, 'Failed to parse payment input', { error: formatError(err) });
      setError(destinationErrorMessage(err, BAD_LOGIN_CODE.test(formatError(err))
        ? t('common:send.loginCodeInvalid')
        : t('send.invalidDestination')));
    } finally {
      setIsLoading(false);
    }
  }, [wallet, paymentInput?.rawInput, prepareSend, t]);

  const parsedInputType = paymentInput?.parsedInput.type;
  const onAmountNext = useCallback(async (
    amount: bigint,
    includeFees?: boolean,
    tokenIdentifier?: string,
    conversionOptions?: ConversionOptions,
  ) => {
    if (amount <= 0n) {
      setError(t('send.invalidAmount'));
      return;
    }
    setFeesIncluded(!!includeFees);

    // Cross-chain: skip prepareSend, the workflow handles route selection + prepare
    if (parsedInputType === 'crossChainAddress') {
      setAmount(String(amount));
      setTokenIdentifier(tokenIdentifier ?? null);
      setCurrentStep('workflow');
      return;
    }

    await prepareSend(
      paymentInput?.paymentRequest || '',
      amount,
      includeFees ? 'feesIncluded' : undefined,
      tokenIdentifier,
      conversionOptions,
    );
  }, [paymentInput?.paymentRequest, parsedInputType, prepareSend, t]);

  const handleSend = useCallback(async (options?: SendPaymentOptions) => {
    if (!prepareResponse) return;
    const hasConversion = !!prepareResponse.conversionEstimate;
    logger.info(LogCategory.PAYMENT, 'handleSend called', {
      hasConversion,
      conversionEstimate: prepareResponse.conversionEstimate ? JSON.parse(JSON.stringify(prepareResponse.conversionEstimate)) : null,
    });
    setProcessingPhase(hasConversion ? 'converting' : 'sending');
    setCurrentStep('processing');
    setIsLoading(true);
    setError(null);

    let listenerId: string | undefined;
    if (hasConversion) {
      try {
        const initialBalance = (await wallet.getInfo({}))?.balanceSats ?? 0;
        listenerId = await wallet.addEventListener({
          onEvent: async (event: SdkEvent) => {
            if (event.type === 'synced') {
              try {
                const currentBalance = (await wallet.getInfo({}))?.balanceSats ?? 0;
                if (currentBalance > initialBalance) {
                  logger.debug(LogCategory.PAYMENT, 'Conversion complete, balance increased', {
                    initialBalance,
                    currentBalance,
                  });
                  setProcessingPhase('sending');
                }
              } catch { /* best-effort balance check */ }
            }
          },
        });
      } catch {
        // If listener setup fails, just stay on 'converting' — non-critical
      }
    }

    // A Lightning send's payment id is its idempotency key, which is what lets
    // a send whose response was lost be looked up afterwards. The SDK takes no
    // key for a send paid through a conversion, so those go without one.
    const method = prepareResponse.paymentMethod;
    const paymentId = method.type === 'bolt11Invoice' && !hasConversion ? crypto.randomUUID() : undefined;
    try {
      try {
        await wallet.sendPayment({ prepareResponse, options, idempotencyKey: paymentId });
      } catch (err) {
        if (!paymentId || method.type !== 'bolt11Invoice') throw err;
        await settleSendError(wallet, paymentId, err, {
          invoice: method.invoiceDetails.invoice.bolt11,
          amountSats: Number(prepareResponse.amount),
          description: method.invoiceDetails.description,
        });
      }
      setPaymentResult('success');
    } catch (err) {
      if (err instanceof UnconfirmedPaymentError) {
        setPaymentResult('unconfirmed');
      } else if (err instanceof PaymentNotSentError) {
        setError(t('send.result.notSentBody'));
        setPaymentResult('failure');
      } else if (isNetworkError(err)) {
        // The send may have gone out, and without a key Glow cannot look it
        // up, so it says the status is unknown rather than inviting a retry.
        logger.warn(LogCategory.PAYMENT, 'Send ended in a network error with no way to look it up', { error: formatError(err) });
        setError(t('send.result.unknownBody'));
        setPaymentResult('unconfirmed');
      } else {
        logger.error(LogCategory.PAYMENT, 'Payment failed', { error: formatError(err) });
        const message = formatError(err);
        setError(ALREADY_EXISTS.test(message)
          ? alreadyPaid()
          : EXPIRED.test(message)
            ? invoiceExpired()
            : PRICE_MOVED.test(message)
              ? t('send.conversionFeeChanged')
              : t('common:send.paymentFailed', { error: err instanceof Error ? err.message : t('common:labels.unknownError') }));
        setPaymentResult('failure');
      }
    } finally {
      if (listenerId) {
        wallet.removeEventListener(listenerId).catch(() => {});
      }
      setProcessingPhase('sending');
      setIsLoading(false);
      setCurrentStep('result');
    }
  }, [wallet, prepareResponse, t]);

  const handleRun = useCallback(async (runner: () => Promise<void>, hasConversion?: boolean) => {
    setProcessingPhase(hasConversion ? 'converting' : 'sending');
    setCurrentStep('processing');
    setIsLoading(true);
    setError(null);

    let listenerId: string | undefined;
    if (hasConversion) {
      try {
        const initialBalance = (await wallet.getInfo({}))?.balanceSats ?? 0;
        listenerId = await wallet.addEventListener({
          onEvent: async (event: SdkEvent) => {
            if (event.type === 'synced') {
              try {
                const currentBalance = (await wallet.getInfo({}))?.balanceSats ?? 0;
                if (currentBalance > initialBalance) {
                  logger.debug(LogCategory.PAYMENT, 'Conversion complete, balance increased', {
                    initialBalance,
                    currentBalance,
                  });
                  setProcessingPhase('sending');
                }
              } catch { /* best-effort balance check */ }
            }
          },
        });
      } catch {
        // If listener setup fails, just stay on 'converting' — non-critical
      }
    }

    try {
      await runner();
      setPaymentResult('success');
    } catch (err) {
      if (err instanceof UnconfirmedPaymentError) {
        setPaymentResult('unconfirmed');
      } else if (err instanceof PaymentNotSentError) {
        setError(t('send.result.notSentBody'));
        setPaymentResult('failure');
      } else if (isNetworkError(err)) {
        logger.warn(LogCategory.PAYMENT, 'Send ended in a network error with no way to look it up', { error: formatError(err) });
        setError(t('send.result.unknownBody'));
        setPaymentResult('unconfirmed');
      } else {
        logger.error(LogCategory.PAYMENT, 'Operation failed during payment flow', { error: formatError(err) });
        setError(PRICE_MOVED.test(formatError(err))
          ? t('send.conversionFeeChanged')
          : t('common:send.operationFailed', { error: err instanceof Error ? err.message : t('common:labels.unknownError') }));
        setPaymentResult('failure');
      }
    } finally {
      if (listenerId) {
        wallet.removeEventListener(listenerId).catch(() => {});
      }
      setProcessingPhase('sending');
      setIsLoading(false);
      setCurrentStep('result');
    }
  }, [wallet, t]);

  const reset = useCallback(() => {
    setCurrentStep('input');
    setAmount('');
    setPrepareResponse(null);
    setError(null);
    setIsLoading(false);
    setFeesIncluded(false);
    setPaymentInput(null);
    setPaymentResult(null);
    setProcessingPhase('sending');
    setAmountFixed(false);
    setTokenIdentifier(null);
  }, []);

  // Return to the amount step from the cross-chain workflow. Clears `amount`
  // first: cross-chain stores it as sats, but the amount step renders in
  // USD/token mode, so a stale sats value would show in the wrong unit
  // (e.g. "406 sats" rendered as "$406"). Start fresh instead.
  const backToAmount = useCallback(() => {
    setAmount('');
    setError(null);
    setCurrentStep('amount');
  }, []);

  return {
    currentStep,
    paymentInput,
    amount,
    error,
    isLoading,
    prepareResponse,
    paymentResult,
    balanceSats,
    tokenBalance,
    feesIncluded,
    processingPhase,
    amountFixed,
    tokenIdentifier,
    clearError: useCallback(() => setError(null), []),
    reset,
    processInput,
    onAmountNext,
    handleSend,
    handleRun,
    setCurrentStep,
    backToAmount,
  };
}
