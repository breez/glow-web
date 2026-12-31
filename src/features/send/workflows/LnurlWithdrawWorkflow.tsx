import React, { useMemo, useState } from 'react';
import type { LnurlWithdrawRequestDetails, LnurlWithdrawResponse } from '@breeztech/breez-sdk-spark';
import { FormError, PrimaryButton, AMOUNT_FIELD_CLASS } from '../../../components/ui';
import { useSheetBack } from '../../../components/ui/sheets/BottomSheetCardContext';
import { logger, LogCategory } from '../../../services/logger';
import { formatError } from '../../../utils/formatError';
import { lnurlRefusal } from '../../../utils/sdkErrorText';
import { formatWithSpaces } from '../../../utils/formatNumber';
import ProcessingStep from '../steps/ProcessingStep';
import { SatAmount } from '../../../components/SatAmount';
import { useTranslation } from 'react-i18next';

// Seconds the SDK waits for the withdrawal to settle before returning. The SDK
// bounds the wait, so the await resolves with the outcome (a settled payment or
// not) and the spinner can't hang.
export const LNURL_WITHDRAW_COMPLETION_TIMEOUT_SECS = 60;

interface LnurlWithdrawWorkflowProps {
  parsed: LnurlWithdrawRequestDetails;
  onBack: () => void;
  /** Runs the withdrawal for `amountSats`. The SDK creates the invoice and posts
   *  it to the LNURL callback; the funds arrive as an ordinary Lightning receive. */
  onWithdraw: (amountSats: number) => Promise<LnurlWithdrawResponse>;
  /** Close the flow once the incoming payment is confirmed. The app-wide
   *  "Payment Received" celebration is driven by the SDK event, not here. */
  onDone: () => void;
}

const LnurlWithdrawWorkflow: React.FC<LnurlWithdrawWorkflowProps> = ({ parsed, onBack, onWithdraw, onDone }) => {
  const { t } = useTranslation(['critical', 'common']);
  // LNURL bounds are in msat; this wallet receives whole sats. Round the floor up
  // and the ceiling down so any chosen amount stays inside the server's msat
  // window, and require at least 1 sat. If no whole sat fits that window (a
  // sub-1-sat ceiling, or a range narrower than a sat that straddles a boundary),
  // maxSats < minSats and the link is unserviceable.
  const maxSats = useMemo(() => Math.floor(parsed.maxWithdrawable / 1000), [parsed]);
  const minSats = useMemo(() => Math.max(1, Math.ceil(parsed.minWithdrawable / 1000)), [parsed]);
  const unserviceable = maxSats < minSats;
  const isFixed = !unserviceable && minSats === maxSats;

  // Editable amounts default to the max (withdraw everything available).
  const [amount, setAmount] = useState<string>(String(maxSats));
  const [error, setError] = useState<string | null>(null);
  const [isWaiting, setIsWaiting] = useState(false);
  useSheetBack(isWaiting ? undefined : onBack);

  const description = parsed.defaultDescription?.trim();
  const sourceHost = useMemo(() => {
    try {
      return new URL(parsed.callback).host;
    } catch {
      return null;
    }
  }, [parsed]);

  // Validate the input as-is rather than coercing it: a non-integer like "5.5"
  // or "1e5" is rejected, never parsed into a different value than shown, so what
  // the field displays is exactly what gets withdrawn.
  const isInteger = /^\d+$/.test(amount);
  const amountNum = isInteger ? parseInt(amount, 10) : NaN;
  const outOfRange = isInteger && (amountNum < minSats || amountNum > maxSats);
  const validAmount = !unserviceable && (isFixed || (isInteger && !outOfRange));
  const inlineError = isFixed || unserviceable || amount === ''
    ? null
    : !isInteger
      ? t('send.withdraw.wholeSats')
      : amountNum < minSats
        ? t('send.withdraw.atLeast', { amount: formatWithSpaces(minSats) })
        : amountNum > maxSats
          ? t('send.withdraw.atMost', { amount: formatWithSpaces(maxSats) })
          : null;

  // Reached only with a valid, in-range amount: the Receive button is disabled
  // otherwise. The SDK waits up to completionTimeoutSecs for settlement, so the
  // await resolves with the outcome and the spinner can't hang.
  const onReceive = async () => {
    const sats = isFixed ? maxSats : amountNum;
    setError(null);
    setIsWaiting(true);
    try {
      const resp = await onWithdraw(sats);
      if (resp.payment) {
        onDone();
        return;
      }
      // Completion window elapsed without settlement.
      setError(t('common:send.withdraw.timedOut'));
      setIsWaiting(false);
    } catch (err) {
      logger.error(LogCategory.PAYMENT, 'LNURL withdraw failed', { error: formatError(err) });
      const reason = lnurlRefusal(err);
      setError(reason && sourceHost
        ? t('send.withdraw.refused', { domain: sourceHost, reason })
        : t('send.withdraw.notCompleted'));
      setIsWaiting(false);
    }
  };

  if (isWaiting) {
    return <ProcessingStep operationType="withdraw" />;
  }

  return (
    <div className="space-y-5">
      {(description || sourceHost) && (
        <div className="text-center">
          {description && <p className="text-spark-text-primary font-medium">{description}</p>}
          {sourceHost && <p className="text-spark-text-secondary text-sm mt-1">{t('send.withdraw.fromHost', { host: sourceHost })}</p>}
        </div>
      )}

      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="block text-sm font-medium text-spark-text-primary">
            {t('common:send.withdraw.amountToReceive')}
          </label>
          {!isFixed && !unserviceable && (
            <span className="text-xs text-spark-text-secondary">
              {t('send.withdraw.range', { min: formatWithSpaces(minSats), max: formatWithSpaces(maxSats) })}
            </span>
          )}
        </div>

        {unserviceable ? (
          <div className="w-full p-4 bg-spark-dark border border-spark-border rounded-xl text-spark-text-secondary text-sm text-center">
            {t('send.withdraw.noValidAmount')}
          </div>
        ) : isFixed ? (
          <div className="w-full p-4 bg-spark-dark border border-spark-border rounded-xl text-spark-text-primary flex items-center justify-center text-2xl font-semibold">
            <SatAmount sats={maxSats} />
          </div>
        ) : (
          <input
            type="number"
            inputMode="numeric"
            value={amount}
            onChange={(e) => { setAmount(e.target.value); setError(null); }}
            placeholder={t('send.amountRange', { min: formatWithSpaces(minSats), max: formatWithSpaces(maxSats) })}
            className={`${AMOUNT_FIELD_CLASS} [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none`}
            min={minSats}
            max={maxSats}
          />
        )}
      </div>

      <FormError error={inlineError || error} />

      <PrimaryButton onClick={onReceive} disabled={!validAmount} className="w-full">
        {t('common:wallet.receive')}
      </PrimaryButton>
    </div>
  );
};

export default LnurlWithdrawWorkflow;
