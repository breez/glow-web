import i18n from 'i18next';
import type { SdkErrorKind } from '@breeztech/breez-sdk-spark';
import { sdkErrorKind } from './sdkErrorKind';

/** The SDK's refusal of an invoice past its expiry. It checks at prepare and
 *  again at send, and an invoice can expire after the parse-time check. */
const EXPIRED = /Invoice has expired/;

export const isInvoiceExpired = (err: unknown): boolean =>
  err instanceof Error && EXPIRED.test(err.message);

/** Reasons the SDK reports under a kind that covers many others, so only the
 *  message tells them apart. Keys resolve per call: this module loads before
 *  i18next has a language. */
const REASONS: [RegExp, string][] = [
  [EXPIRED, 'critical:send.invoiceExpired'],
  // The Spark operators' refusal of a second send to a payment hash: the
  // invoice was already paid. The SDK accepts it at prepare, so only the send
  // reports it. Matches the gRPC status, which is stable, not its message.
  [/status: AlreadyExists/, 'critical:send.alreadyPaid'],
  // The price moved past the slippage since prepare. Nothing was spent.
  [/conversion price moved/, 'critical:send.conversionFeeChanged'],
  // Leaf selection gives up while leaves are reserved but still counted in the
  // balance: after a reload cuts a leaf swap short, the SDK holds them for up
  // to five minutes before releasing them.
  [/Failed to select leaves/, 'critical:send.balanceSettling'],
  [/rate drift/, 'critical:send.crossChain.rateDrift'],
  [/amount too small to cover|below LNURL minimum/i, 'critical:send.amountTooSmall'],
  [/exceeds LNURL maximum/, 'critical:send.amountTooLarge'],
];

const knownReason = (err: unknown): string | undefined =>
  err instanceof Error ? REASONS.find(([pattern]) => pattern.test(err.message))?.[1] : undefined;

/** The kinds the SDK only raises before a payment leaves. */
const BEFORE_SENDING = new Set<SdkErrorKind | undefined>([
  'insufficientFunds',
  'invalidInput',
  'invalidUuid',
  'conversionAmountOutOfRange',
  'crossChainAmountOutOfRange',
  'crossChainRouteUnavailable',
  'crossChainDisabled',
]);

/** Whether a send's error proves the payment did not go out. Any other error,
 *  `sparkError` included, can come after the funds were locked for it, and the
 *  payment can still complete. */
export const provesNotSent = (err: unknown): boolean =>
  knownReason(err) !== undefined || BEFORE_SENDING.has(sdkErrorKind(err));

/** The kind names an amount outside the limits, but only the message says which limit. */
const isTooSmall = (message: string) => /too small|minimum|doesn't cover/i.test(message);

/**
 * What to tell the person about an SDK error: what happened and what to do
 * next. Picked by the error's kind, never quoting its message, which is written
 * for developers. `fallback` covers every kind with nothing better to say.
 */
export function sdkErrorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const reason = knownReason(err);
  if (reason) return i18n.t(reason);
  switch (sdkErrorKind(err)) {
    case 'insufficientFunds':
      return i18n.t('critical:send.insufficientFunds');
    case 'networkError':
      return i18n.t('common:send.networkError');
    case 'conversionAmountOutOfRange':
      return i18n.t(isTooSmall(err.message) ? 'critical:send.amountTooSmall' : 'critical:send.amountTooLarge');
    case 'crossChainAmountOutOfRange':
      return i18n.t(isTooSmall(err.message)
        ? 'critical:send.crossChain.amountTooSmall'
        : 'critical:send.crossChain.amountTooLarge');
    case 'crossChainRouteUnavailable':
      return i18n.t(err.message.includes('temporarily unavailable')
        ? 'critical:send.crossChain.networkUnavailable'
        : 'critical:send.crossChain.networkNotSupported');
    case 'crossChainDisabled':
      return i18n.t('common:receive.crossChain.usdDisabled');
    default:
      return fallback;
  }
}

/** The reason an LNURL service gave for refusing a request, which LUD-06 has it
 *  write for the person paying. */
export function lnurlRefusal(err: unknown): string | undefined {
  if (sdkErrorKind(err) !== 'lnurlError') return undefined;
  const reason = /endpoint error: ([\s\S]*)/.exec((err as Error).message)?.[1];
  return reason?.trim().replace(/\.+$/, '') || undefined;
}

/**
 * What to tell the person when a recipient's LNURL service gave Glow no
 * invoice to pay. One kind covers a service that refused, one that did not
 * answer, and one whose answer cannot be used, and each has another next step.
 */
export function lnurlPayErrorText(err: unknown, domain: string, fallback: string): string {
  if (sdkErrorKind(err) !== 'lnurlError') return sdkErrorText(err, fallback);
  const reason = lnurlRefusal(err);
  if (reason) return i18n.t('critical:send.lnurl.refused', { domain, reason });
  const { message } = err as Error;
  if (message.includes('error calling lnurl endpoint')) return i18n.t('common:send.lnurlAuth.unreachable', { domain });
  if (/invalid (response|invoice|uri)/.test(message)) return i18n.t('critical:send.lnurl.badReply', { domain });
  return fallback;
}
