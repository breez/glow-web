import i18n from 'i18next';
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
  [/amount too small to cover/i, 'critical:send.amountTooSmall'],
];

/** The kind names an amount outside the limits, but only the message says which limit. */
const isTooSmall = (message: string) => /too small|minimum|doesn't cover/i.test(message);

/**
 * What to tell the person about an SDK error: what happened and what to do
 * next. Picked by the error's kind, never quoting its message, which is written
 * for developers. `fallback` covers every kind with nothing better to say.
 */
export function sdkErrorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const reason = REASONS.find(([pattern]) => pattern.test(err.message));
  if (reason) return i18n.t(reason[1]);
  switch (sdkErrorKind(err)) {
    case 'insufficientFunds':
      return i18n.t('critical:send.insufficientFundsBody');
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
    case 'lnurlError':
      return i18n.t('critical:send.recipientRefused');
    default:
      return fallback;
  }
}
