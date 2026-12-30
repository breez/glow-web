import React, { useState } from 'react';
import { DialogHeader, PrimaryButton, LoadingSpinner, FormError, AMOUNT_FIELD_CLASS } from '../../components/ui';
import { MoonPayIcon } from '../../components/Icons';
import { SimpleAlert } from '../../components/AlertCard';
import { normalizeDecimalInput } from '../../utils/decimalInput';
import { MOONPAY_QUICK_AMOUNTS_USD, parseMoonpayAmount } from './moonpay';
import { useTranslation } from 'react-i18next';

interface MoonpayAmountStepProps {
  title?: string;
  /** Why MoonPay would refuse the amount, or null when it takes it. */
  amountError: (amount: bigint) => string | null;
  /** Opens MoonPay for the amount, in USD at 6 decimals. */
  onContinue: (amount: bigint) => Promise<void>;
  /** What to show when `onContinue` throws. */
  openErrorText?: (e: unknown, fallback: string) => string;
  note?: string;
  onBack?: () => void;
  onClose: () => void;
}

export const MoonpayHeaderIcon: React.FC = () => (
  <div className="w-5 h-5 rounded-sm bg-white flex items-center justify-center p-0.5">
    <MoonPayIcon className="w-full h-full text-[#7B36D9]" />
  </div>
);

const MoonpayAmountStep: React.FC<MoonpayAmountStepProps> = ({ title = 'MoonPay', amountError, onContinue, openErrorText, note, onBack, onClose }) => {
  const [usdInput, setUsdInput] = useState('');
  const { t } = useTranslation('common');
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = parseMoonpayAmount(usdInput);

  const handleAmountChange = (value: string) => {
    const normalized = normalizeDecimalInput(value);
    if (!/^\d*\.?\d{0,2}$/.test(normalized)) return;
    setUsdInput(normalized);
    setError(null);
  };

  const handleContinue = async () => {
    if (amount === null) return;
    const refusal = amountError(amount);
    if (refusal) {
      setError(refusal);
      return;
    }
    setIsOpening(true);
    try {
      await onContinue(amount);
      onClose();
    } catch (e) {
      const fallback = t('buy.moonpayOpenFailed');
      setError(openErrorText?.(e, fallback) ?? fallback);
    } finally {
      setIsOpening(false);
    }
  };

  return (
    <>
      <DialogHeader title={title} onClose={onClose} onBack={onBack} icon={<MoonpayHeaderIcon />} />
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-spark-text-primary mb-2">{t('send.amount')}</label>
          <input
            type="text"
            inputMode="decimal"
            enterKeyHint="done"
            value={usdInput}
            onChange={(e) => handleAmountChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleContinue();
              }
            }}
            placeholder={t('receive.crossChain.enterUsd')}
            disabled={isOpening}
            className={AMOUNT_FIELD_CLASS}
            data-testid="moonpay-amount-input"
          />
        </div>

        <div className="flex gap-2">
          {MOONPAY_QUICK_AMOUNTS_USD.map((quickAmount) => (
            <button
              key={quickAmount}
              type="button"
              onClick={() => {
                setUsdInput(String(quickAmount));
                setError(null);
              }}
              disabled={isOpening}
              className={`flex-1 py-2 rounded-lg text-sm font-mono font-medium transition-all ${
                usdInput === String(quickAmount)
                  ? 'bg-spark-primary text-white'
                  : 'bg-transparent border border-spark-border text-spark-text-secondary hover:text-spark-text-primary hover:border-spark-border-light'
              }`}
            >
              ${quickAmount}
            </button>
          ))}
        </div>

        {note && (
          <SimpleAlert variant="info">
            {note}
          </SimpleAlert>
        )}

        <FormError error={error} />

        <PrimaryButton
          onClick={handleContinue}
          disabled={isOpening || amount === null}
          className="w-full"
          data-testid="moonpay-continue-button"
        >
          {isOpening ? <LoadingSpinner size="small" /> : t('actions.continue')}
        </PrimaryButton>
      </div>
    </>
  );
};

export default MoonpayAmountStep;
