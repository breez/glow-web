import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';

/** What a Lightning send that ended in a network error actually did. */
export type SendOutcome = 'completed' | 'failed' | 'unconfirmed';

/** A send whose request may have reached the network before its response was
 *  lost, so it can still complete. Showing it as failed is what leads to a
 *  second payment to the same recipient. */
export class UnconfirmedPaymentError extends Error {
  constructor() {
    super();
    this.name = 'UnconfirmedPaymentError';
  }
}

/** The send reached the operators and came back failed, so no funds left. */
export class PaymentNotSentError extends Error {
  constructor() {
    super();
    this.name = 'PaymentNotSentError';
  }
}

/** The SDK's error for a request whose response never arrived. SDKs that set
 *  `kind` name it; older ones only say it in the message, from the Spark
 *  service provider as "network error" and from other services as
 *  "Network error". */
export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if ((err as Error & { kind?: string }).kind === 'NetworkError') return true;
  return /network error/i.test(err.message);
}

/**
 * Looks the send up after a network error, by the idempotency key it was sent
 * with (a Lightning send's payment id). The sync is what finishes a send whose
 * response was lost, so the lookup comes after it. Anything short of a payment
 * that settled either way stays unconfirmed: the send may still be resumed.
 */
export async function checkSendAfterNetworkError(wallet: BreezSdk, paymentId: string): Promise<SendOutcome> {
  try {
    const { lastSyncError } = await wallet.syncWallet({});
    if (lastSyncError) {
      logger.warn(LogCategory.PAYMENT, 'Sync failed while confirming a send', { paymentId });
      return 'unconfirmed';
    }
  } catch (err) {
    logger.warn(LogCategory.PAYMENT, 'Sync failed while confirming a send', { paymentId, error: formatError(err) });
    return 'unconfirmed';
  }

  try {
    const { payment } = await wallet.getPayment({ paymentId });
    logger.info(LogCategory.PAYMENT, 'Found send after network error', { paymentId, status: payment.status });
    if (payment.status === 'completed') return 'completed';
    if (payment.status === 'failed') return 'failed';
    return 'unconfirmed';
  } catch (err) {
    logger.info(LogCategory.PAYMENT, 'Send not found after network error', { paymentId, error: formatError(err) });
    return 'unconfirmed';
  }
}

/**
 * Turns a failed send into its real outcome. Resolves when the payment
 * completed after all, and otherwise throws: the original error when it was not
 * a network error, `PaymentNotSentError` when the payment failed, and
 * `UnconfirmedPaymentError` when its outcome is still unknown.
 */
export async function settleSendError(wallet: BreezSdk, paymentId: string, err: unknown): Promise<void> {
  if (!isNetworkError(err)) throw err;
  logger.warn(LogCategory.PAYMENT, 'Send ended in a network error, checking its outcome', {
    paymentId,
    error: formatError(err),
  });
  const outcome = await checkSendAfterNetworkError(wallet, paymentId);
  if (outcome === 'completed') return;
  throw outcome === 'failed' ? new PaymentNotSentError() : new UnconfirmedPaymentError();
}
