import i18n from 'i18next';
import { sdkErrorKind } from '../../utils/sdkErrorKind';

/** Whether only another amount helps, so the same sale isn't worth another try. */
export function needsNewAmount(e: unknown): boolean {
  const kind = sdkErrorKind(e);
  return kind === 'crossChainAmountOutOfRange' || kind === 'conversionAmountOutOfRange';
}

/** What went wrong while selling and what to do next, by the SDK's error kind. The SDK's own message is only logged. */
export function sellErrorText(e: unknown, fallback: string): string {
  if (needsNewAmount(e)) return i18n.t('critical:sell.amountUnavailable');
  switch (sdkErrorKind(e)) {
    case 'networkError':
      return i18n.t('common:send.networkError');
    case 'crossChainRouteUnavailable':
      return i18n.t('critical:sell.routeUnavailable');
    default:
      return fallback;
  }
}
