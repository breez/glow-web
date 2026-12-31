import type { BreezSdk, SuccessActionProcessed } from '@breeztech/breez-sdk-spark';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';
import {
  forgetUnconfirmedSend,
  getUnconfirmedSends,
  rememberUnconfirmedSend,
  type UnconfirmedSend,
} from '@/services/unconfirmedSends';

/** What the payments list needs to show a send it cannot confirm yet. */
export type SendRecord = Omit<UnconfirmedSend, 'paymentId' | 'sentAt'>;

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
  if ((err as Error & { kind?: string }).kind === 'networkError') return true;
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
export async function settleSendError(
  wallet: BreezSdk,
  paymentId: string,
  err: unknown,
  send: SendRecord,
): Promise<void> {
  if (!isNetworkError(err)) throw err;
  logger.warn(LogCategory.PAYMENT, 'Send ended in a network error, checking its outcome', {
    paymentId,
    error: formatError(err),
  });
  const outcome = await checkSendAfterNetworkError(wallet, paymentId);
  if (outcome === 'completed') return;
  if (outcome === 'failed') throw new PaymentNotSentError();
  // Listed as unconfirmed until the network says what became of it, so the
  // user can see it went out and that sending again is not yet safe.
  rememberUnconfirmedSend({ ...send, paymentId, sentAt: Math.floor(Date.now() / 1000) });
  throw new UnconfirmedPaymentError();
}

/** The LNURL service's message on a send whose response was lost: the sync that
 *  found the payment also decrypted it. */
export async function getStoredSuccessAction(wallet: BreezSdk, paymentId: string): Promise<SuccessActionProcessed | undefined> {
  try {
    const { payment } = await wallet.getPayment({ paymentId });
    return payment.details?.type === 'lightning' ? payment.details.lnurlPayInfo?.processedSuccessAction : undefined;
  } catch (err) {
    logger.info(LogCategory.PAYMENT, 'Could not read a send\'s success action', { paymentId, error: formatError(err) });
    return undefined;
  }
}

/**
 * Settles one remembered send. It stays while its outcome is unknown, and also
 * while it went through but the SDK does not list it yet, so it never vanishes
 * from the payments list. `lastSyncedAt` is when a sync last reached the
 * operators. Returns whether the send was settled.
 */
async function settleUnconfirmedSend(
  wallet: BreezSdk,
  send: UnconfirmedSend,
  lastSyncedAt: number | undefined,
): Promise<boolean> {
  try {
    const { payment } = await wallet.getPayment({ paymentId: send.paymentId });
    // Listed by the SDK, which shows it from here on: as pending under
    // Unconfirmed while it is, and in Payments once it settles.
    return payment.status !== 'pending';
  } catch {
    // Not listed. Settled as not sent only once a sync has reached the
    // operators since the send, since that sync lists a send that left, and
    // the operators hold no Lightning payment for its invoice either. A send
    // routed to a Spark address only shows in the sync.
  }
  if (lastSyncedAt === undefined || lastSyncedAt <= send.sentAt) return false;
  try {
    const { status } = await wallet.fetchLightningSendStatus({ invoice: send.invoice });
    return status === undefined || status === 'failed';
  } catch (err) {
    logger.info(LogCategory.PAYMENT, 'Could not check an unconfirmed send', {
      paymentId: send.paymentId,
      error: formatError(err),
    });
    return false;
  }
}

/** Settles every remembered send it can. Returns whether any was settled. */
export async function settleUnconfirmedSends(wallet: BreezSdk, lastSyncedAt: number | undefined): Promise<boolean> {
  const sends = getUnconfirmedSends();
  if (sends.length === 0) return false;
  const settled = await Promise.all(sends.map(send => settleUnconfirmedSend(wallet, send, lastSyncedAt)));
  sends.forEach((send, i) => {
    if (!settled[i]) return;
    logger.info(LogCategory.PAYMENT, 'Unconfirmed send settled', { paymentId: send.paymentId });
    forgetUnconfirmedSend(send.paymentId);
  });
  return settled.some(Boolean);
}
