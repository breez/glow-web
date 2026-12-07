import React from 'react';
import { CopyableRow, PrimaryButton, FormError } from '../../../components/ui';
import { SimpleAlert } from '../../../components/AlertCard';
import { useSheetBack } from '../../../components/ui/sheets/BottomSheetCardContext';
import { FeeBreakdownCard, SimpleFeeBreakdown } from '../../../components/FeeBreakdownCard';
import { SpinnerIcon } from '../../../components/Icons';
import { SatAmount } from '../../../components/SatAmount';
import { FiatAmount } from '../../../components/FiatAmount';
import { formatTokenAmount, satsToFiat } from '../../../utils/tokenFormatting';
import { truncateAddress } from '../../../utils/crossChainFormat';
import { useStableBalance } from '../../../contexts/StableBalanceContext';
import { useFiatOverride } from '../../../hooks/useAmountInput';
import { getDisplayFiatCurrency, getFiatSettings } from '../../../services/settings';
import { useBalanceValidation } from '../hooks/useBalanceValidation';
import { toSats } from '../../../types/sats';
import type { ConversionEstimate } from '@breeztech/breez-sdk-spark';
import { useTranslation } from 'react-i18next';

export interface SendDestination {
  label: string;
  value: string;
}

export interface ConfirmStepProps {
  amountSats: bigint | null;
  feesSat: number | null;
  feesIncluded?: boolean;
  conversionEstimate?: ConversionEstimate | null;
  balanceSats?: number;
  tokenBalance?: bigint;
  /** Who the payment pays. Absent only when there is no prepared payment method
   *  to read it from, i.e. the prepare-failed render. */
  destination?: SendDestination;
  error: string | null;
  isLoading: boolean;
  /** Force the send action disabled regardless of the balance check, e.g. when
   *  prepare failed and there is no response to send. */
  disableConfirm?: boolean;
  onBack?: () => void;
  onConfirm: () => void;
}

const ConfirmStep: React.FC<ConfirmStepProps> = ({ amountSats, feesSat, feesIncluded, conversionEstimate, balanceSats, tokenBalance, destination, error, isLoading, disableConfirm, onBack, onConfirm }) => {
  const { t } = useTranslation(['critical', 'common']);
  const stableBalance = useStableBalance();
  const isTokenMode = stableBalance.isActive && !!stableBalance.displayConfig && !!conversionEstimate;
  const balance = useBalanceValidation(isTokenMode, undefined, balanceSats, tokenBalance);
  useSheetBack(isLoading ? undefined : onBack);

  const amount = Number(amountSats || 0n);
  const fee = Number(feesSat || 0);
  const total = feesIncluded ? amount : amount + fee;

  // Convert the total to a validated Sats for the balance check. `total` is
  // sourced from a prepare response so in practice this never exceeds the
  // cap; if it somehow did, treat as insufficient funds.
  const totalSats = toSats(total);
  // The prepare-failed render has no fee and no conversion estimate to check
  // against, so the check reduces to "amount > sat balance" and reports
  // insufficient funds for a wallet holding its balance in a token. Skip it:
  // the prepare error is the one worth showing, and send is disabled anyway.
  const insufficientBalance = !disableConfirm && (totalSats === null
    ? true
    : balance.checkInsufficientFunds({ totalSats, conversionEstimate }));
  const balanceError = insufficientBalance ? t('send.insufficientFunds') : null;

  // Token-formatted values from conversion estimate
  const tokenAmount = isTokenMode && balance.config
    ? formatTokenAmount(BigInt(conversionEstimate!.amountIn), balance.config)
    : null;
  const tokenFee = isTokenMode && balance.config
    ? formatTokenAmount(BigInt(conversionEstimate!.fee), balance.config, { fullPrecision: true })
    : null;

  // In the currency the balance header shows. Token mode gets none: its
  // conversion card already states the amounts in fiat.
  const fiat = useFiatOverride(getDisplayFiatCurrency());
  const fiatUnits = fiat && !isTokenMode && getFiatSettings().selectedCurrencies.length > 0
    ? BigInt(Math.round(satsToFiat(total, fiat.btcFiatRate) * 10 ** fiat.config.decimals))
    : 0n;

  return (
    <div className="space-y-6">
      {/* Total amount display — always show sats */}
      <div className="text-center py-4">
        <p className="text-spark-text-muted text-sm mb-2">{t('send.youAreSending')}</p>
        <div className="flex items-baseline justify-center gap-2">
          <span className="text-4xl font-mono font-bold text-spark-text-primary">
            <SatAmount sats={total} />
          </span>
        </div>
        {fiat && fiatUnits > 0n && (
          <p dir="ltr" className="mt-2 text-spark-text-secondary text-sm font-mono" data-testid="send-fiat-equivalent">
            <span className="relative inline-block">
              <span className="absolute right-full">~</span>
              <FiatAmount text={formatTokenAmount(fiatUnits, fiat.config)} />
            </span>
          </p>
        )}
      </div>

      {destination && (
        <CopyableRow
          label={destination.label}
          value={destination.value}
          display={truncateAddress(destination.value, 32)}
          data-testid="send-destination"
        />
      )}

      {/* Sats breakdown */}
      <SimpleFeeBreakdown amount={feesIncluded ? amount - fee : amount} fee={fee} amountLabel={feesIncluded ? t('send.recipientGets') : t('common:send.amount')} />

      {/* Token conversion details */}
      {isTokenMode && tokenAmount && tokenFee && (
        <FeeBreakdownCard
          useRawStrings
          items={[
            { label: t('send.conversionAmount'), value: tokenAmount },
            { label: t('send.conversionFee'), value: tokenFee },
          ]}
        />
      )}

      {balanceError ? <FormError error={balanceError} /> : error && <SimpleAlert variant="error" hideIcon>{error}</SimpleAlert>}

      <PrimaryButton
        onClick={onConfirm}
        disabled={isLoading || insufficientBalance || disableConfirm}
        className="w-full"
        data-testid="send-confirm-button"
      >
        {isLoading ? (
          <span className="flex items-center justify-center gap-2">
            <SpinnerIcon size="md" />
            {t('common:send.processingEllipsis')}
          </span>
        ) : (
          t('common:send.crossChain.send')
        )}
      </PrimaryButton>
    </div>
  );
};

export default ConfirmStep;
