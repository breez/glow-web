import React, { useEffect, useState, useMemo } from 'react';
import type { ConversionOptions } from '@breeztech/breez-sdk-spark';
import { FormError, PrimaryButton, AMOUNT_FIELD_CLASS } from '../../../components/ui';
import { SimpleAlert } from '../../../components/AlertCard';
import { useSheetBack } from '../../../components/ui/sheets/BottomSheetCardContext';
import { SpinnerIcon } from '../../../components/Icons';
import { formatQuickAmount, pickQuickAmounts } from '../../../utils/tokenFormatting';
import CurrencySwitcher from '../../../components/ui/CurrencySwitcher';
import { useAmountInput, useFiatOverride, useFiatRotation } from '../../../hooks/useAmountInput';
import { useBalanceValidation } from '../hooks/useBalanceValidation';
import { useHasPendingConversion } from '../../../contexts/WalletContext';
import { dismissKeyboard } from '../../../utils/keyboard';
import { SatAmount } from '../../../components/SatAmount';
import { FiatAmount } from '../../../components/FiatAmount';
import { useTranslation } from 'react-i18next';

export interface AmountStepProps {
  paymentInput: string;
  amount: string;
  balanceSats?: number;
  tokenBalance?: bigint;
  isLoading: boolean;
  error: string | null;
  onBack: () => void;
  onNext: (amount: bigint, feesIncluded?: boolean, tokenIdentifier?: string, conversionOptions?: ConversionOptions) => void;
  /** Show amount input before destination (used for cross-chain) */
  amountFirst?: boolean;
}

const AmountStep: React.FC<AmountStepProps> = ({
  paymentInput,
  amount,
  balanceSats,
  tokenBalance,
  isLoading,
  error,
  onBack,
  onNext,
  amountFirst = false,
}) => {
  const { t } = useTranslation(['critical', 'common']);
  // Fiat entry without a stable-balance token, funded from BTC. Cross-chain
  // ("Send USD", amountFirst) delivers dollars, so it starts in USD; plain BTC
  // sends start in sats with the header's currency as the toggle.
  const fiat = useFiatRotation();
  const fiatOverride = useFiatOverride(amountFirst ? 'USD' : fiat.activeFiatId, amountFirst);

  const input = useAmountInput({ initialAmount: amount, balanceSats, tokenBalance, fiatOverride });
  const {
    amountInput: localAmount,
    setAmount,
    setAmountInput: setLocalAmount,
    isTokenMode,
    setIsTokenMode,
    tokenIdentifier,
    tokenSymbol,
    config,
    quickAmountScale,
    parseToSats,
    tokenBalanceDisplay,
    formatSatsAsTokenDisplay,
    tokenSendAllBelowThreshold,
  } = input;

  const balance = useBalanceValidation(isTokenMode, setIsTokenMode, balanceSats, tokenBalance, fiatOverride);
  const hasPendingConversion = useHasPendingConversion();
  useSheetBack(isLoading ? undefined : onBack);

  const [feesIncluded, setFeesIncluded] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Sync the parent-provided amount into the input when it changes (e.g. when
  // the dialog re-opens with a prior value).
  useEffect(() => {
    setLocalAmount(amount || '');
  }, [amount, setLocalAmount]);

  const handleToggleDenomination = () => {
    fiat.step(input);
    setFeesIncluded(false);
  };

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setAmount(e.target.value);
    setFeesIncluded(false);
  };

  const validAmount = isTokenMode
    ? localAmount !== '' && parseFloat(localAmount) > 0
    : localAmount !== '' && parseInt(localAmount) > 0;

  const quickAmounts = pickQuickAmounts(balance.spendableDisplay, quickAmountScale);
  const amountNum = isTokenMode ? parseFloat(localAmount) || 0 : parseInt(localAmount) || 0;

  // Send All target value in BTC-as-fiat (when in token mode without a token
  // balance). null when not applicable or rounds below displayable.
  const sendAllBtcInTokenDisplay = balanceSats !== undefined ? formatSatsAsTokenDisplay(balanceSats) : null;
  const hasTokenBalance = tokenBalance !== undefined && tokenBalance > 0n;
  const showSendAll = hasTokenBalance || (balanceSats !== undefined && balanceSats > 0);

  const isSendAllToken = isTokenMode && hasTokenBalance && localAmount === tokenBalanceDisplay && feesIncluded;
  const isSendAllBtcInTokenMode = isTokenMode
    && !hasTokenBalance
    && sendAllBtcInTokenDisplay !== null
    && localAmount === sendAllBtcInTokenDisplay
    && feesIncluded;
  const isSendAllSats = !isTokenMode && balanceSats !== undefined && amountNum === balanceSats && feesIncluded;
  const isSendAll = isSendAllSats || isSendAllToken || isSendAllBtcInTokenMode;

  const handleNext = async () => {
    if (!validAmount) return;
    setLocalError(null);

    // Dismiss the keyboard before advancing to confirm: the confirm
    // step has no inputs and shouldn't inherit an open keyboard.
    await dismissKeyboard();

    // Token send-all bypasses validation: amount goes directly as tokenBalance to the SDK
    if (isTokenMode && isSendAllToken && tokenBalance && tokenIdentifier) {
      onNext(
        tokenBalance,
        true,
        tokenIdentifier,
        { conversionType: { type: 'toBitcoin', fromTokenIdentifier: tokenIdentifier } },
      );
      return;
    }

    // BTC send-all displayed in token mode — pass the raw sats balance to
    // avoid losing precision through fiat→sats round-tripping.
    if (isSendAllBtcInTokenMode && balanceSats !== undefined) {
      onNext(BigInt(balanceSats), true);
      return;
    }

    const validationError = balance.validateAmount(localAmount, feesIncluded);
    if (validationError) {
      setLocalError(validationError);
      return;
    }

    // Cross-chain funded from a token (USDB) balance: pass the amount in token
    // base units + tokenIdentifier so the workflow uses it directly instead of
    // round-tripping USD→sats→token (which loses ~sub-cent precision, e.g. $5 →
    // 4 999 771). Only cross-chain (amountFirst); all other sends keep parseToSats.
    if (amountFirst && isTokenMode && config && tokenIdentifier) {
      onNext(
        BigInt(Math.round(parseFloat(localAmount) * 10 ** config.decimals)),
        feesIncluded,
        tokenIdentifier,
      );
      return;
    }

    // Safe to parse — validateAmount already confirmed the input is valid
    onNext(parseToSats(localAmount)!, feesIncluded);
  };

  // Inline balance error — surface "Amount exceeds available balance" as the
  // user types instead of waiting for them to click Continue. Skipped for
  // empty/zero input (don't nag while still typing) and for send-all
  // (which intentionally fills the full balance with feesIncluded on).
  const inlineBalanceError = useMemo(() => {
    if (amountNum <= 0) return null;
    if (isSendAll) return null;
    return balance.exceedsBalance(amountNum) ? t('send.exceedsBalance') : null;
  }, [amountNum, isSendAll, balance, t]);

  const destinationSection = (
    <div>
      <label className="block text-sm font-medium text-spark-text-primary mb-2">
        {t('common:send.destination')}
      </label>
      <div className="w-full p-4 bg-spark-dark border border-spark-border rounded-xl text-spark-text-secondary font-mono text-sm break-all selectable">
        {paymentInput}
      </div>
    </div>
  );

  const amountSection = (
    <div>
        <label className="block text-sm font-medium text-spark-text-primary mb-2">
          {t('common:send.amount')}
        </label>
        <div className="relative">
          <input
            type={isTokenMode ? 'text' : 'number'}
            inputMode={isTokenMode ? 'decimal' : 'numeric'}
            enterKeyHint="done"
            value={localAmount}
            onChange={handleAmountChange}
            onKeyDown={async (e) => {
              // Enter on the amount field commits and advances to
              // the confirm step. Matches the soft keyboard's Done
              // action hint.
              if (e.key === 'Enter') {
                e.preventDefault();
                if (validAmount && !isLoading) {
                  await handleNext();
                }
              }
            }}
            placeholder={isTokenMode && config ? t('send.enterAmountIn', { currency: config.currencyCode }) : t('send.enterAmount')}
            className={`${AMOUNT_FIELD_CLASS} pe-16 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none read-only:cursor-not-allowed`}
            disabled={isLoading}
            readOnly={isSendAll}
            min={isTokenMode ? undefined : 1}
            data-testid="amount-input"
          />
          {/* Cross-chain ("Send USD", amountFirst) is USD-only: no sats toggle. */}
          {!amountFirst && tokenSymbol && (
            <CurrencySwitcher
              isTokenMode={isTokenMode}
              tokenSymbol={tokenSymbol}
              onSwitch={handleToggleDenomination}
              disabled={isLoading}
            />
          )}
        </div>

        {/* Quick amount buttons */}
        <div className="flex gap-2 mt-3">
          {quickAmounts.map((quickAmount) => {
            const isSelected = amountNum === quickAmount && !isSendAll;
            return (
              <button
                key={quickAmount}
                onClick={() => { setLocalAmount(String(quickAmount)); setFeesIncluded(false); setLocalError(null); }}
                className={`flex-1 py-2 rounded-lg text-sm font-mono font-medium transition-all ${
                  isSelected
                    ? 'bg-spark-primary text-white'
                    : 'bg-transparent border border-spark-border text-spark-text-secondary hover:text-spark-text-primary hover:border-spark-border-light'
                }`}
              >
                {isTokenMode && config ? <FiatAmount text={formatQuickAmount(quickAmount, config)} /> : <SatAmount sats={quickAmount} />}
              </button>
            );
          })}
          {showSendAll && (
            <button
              onClick={() => {
                // Sats mode with non-zero BTC: fill with BTC balance.
                // When BTC=0 (e.g., auto-converted to tokens in stable mode),
                // fall through to the token branch so Send All switches
                // denominations instead of inputting 0.
                if (!isTokenMode && balanceSats !== undefined && balanceSats > 0) {
                  setLocalAmount(String(balanceSats));
                } else if (hasTokenBalance && tokenBalanceDisplay) {
                  // Token send-all: switch to token mode + show token balance
                  if (!isTokenMode) setIsTokenMode(true);
                  setLocalAmount(tokenBalanceDisplay);
                } else if (sendAllBtcInTokenDisplay !== null) {
                  // No token balance but in token mode. Fill with BTC sats
                  // converted to fiat so the input stays in the user's chosen
                  // unit instead of jumping back to sats.
                  setLocalAmount(sendAllBtcInTokenDisplay);
                } else if (balanceSats !== undefined) {
                  // Sats mode (with or without stable balance)
                  setLocalAmount(String(balanceSats));
                }
                setFeesIncluded(true);
                setLocalError(null);
              }}
              disabled={tokenSendAllBelowThreshold || hasPendingConversion}
              title={hasPendingConversion ? t('send.balanceUpdating') : undefined}
              className={`flex-1 py-2 rounded-lg text-sm font-medium transition-all ${
                tokenSendAllBelowThreshold || hasPendingConversion
                  ? 'opacity-40 cursor-not-allowed border border-spark-border text-spark-text-secondary'
                  : isSendAll
                    ? 'bg-spark-primary text-white'
                    : 'bg-transparent border border-spark-border text-spark-text-secondary hover:text-spark-text-primary hover:border-spark-border-light'
              }`}
            >
              {hasPendingConversion ? (
                <span className="inline-flex items-center justify-center gap-1.5">
                  <SpinnerIcon size="xs" />
                  {t('send.sendAll')}
                </span>
              ) : t('send.sendAll')}
            </button>
          )}
        </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {amountFirst ? <>{amountSection}{destinationSection}</> : <>{destinationSection}{amountSection}</>}

      {inlineBalanceError || localError ? (
        <FormError error={inlineBalanceError || localError} />
      ) : (
        error && <SimpleAlert variant="error" hideIcon>{error}</SimpleAlert>
      )}

      <PrimaryButton
        onClick={handleNext}
        disabled={isLoading || !validAmount || !!inlineBalanceError}
        className="w-full"
      >
        {isLoading ? (
          <span className="flex items-center justify-center gap-2">
            <SpinnerIcon />
            {t('common:send.processingEllipsis')}
          </span>
        ) : t('common:actions.continue')}
      </PrimaryButton>
    </div>
  );
};

export default AmountStep;
