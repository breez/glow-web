import React, { useState } from 'react';
import { DialogHeader, PrimaryButton, LoadingSpinner, FormError, AMOUNT_FIELD_CLASS } from '../../components/ui';
import { MtPelerinIcon } from '../../components/Icons';
import CurrencySwitcher from '../../components/ui/CurrencySwitcher';
import { SimpleAlert } from '../../components/AlertCard';
import { FiatAmount } from '../../components/FiatAmount';
import { SatAmount } from '../../components/SatAmount';
import { useWallet } from '../../contexts/WalletContext';
import { useFiatData } from '../../contexts/FiatDataContext';
import { getDisplayFiatCurrency, getFiatSettings } from '../../services/settings';
import { logger, LogCategory } from '../../services/logger';
import { formatError } from '../../utils/formatError';
import { MIN_SATS_QUICK_AMOUNT, buildFiatDisplayConfig, fixedQuickAmounts, formatQuickAmount } from '../../utils/tokenFormatting';
import { MT_PELERIN_QUICK_AMOUNTS_USD, getMtPelerinUrl, mtPelerinUnits, parseMtPelerinAmount } from './mtPelerin';
import { openBuyUrl } from './openBuyUrl';
import { useTranslation } from 'react-i18next';

interface MtPelerinAmountStepProps {
  isStableBalanceActive: boolean;
  onBack?: () => void;
  onClose: () => void;
}

const mtPelerinHeaderIcon = (
  <div className="w-5 h-5 rounded-sm bg-white flex items-center justify-center p-0.5">
    <MtPelerinIcon className="w-full h-full text-[#59C6F2]" />
  </div>
);

const MtPelerinAmountStep: React.FC<MtPelerinAmountStepProps> = ({ isStableBalanceActive, onBack, onClose }) => {
  const { t } = useTranslation('common');
  const wallet = useWallet();
  const { fiatCurrencies, fiatRates } = useFiatData();
  const [units] = useState(() => mtPelerinUnits(getFiatSettings().selectedCurrencies, getDisplayFiatCurrency()));
  const [unitIndex, setUnitIndex] = useState(0);
  const unit = units[unitIndex];
  const [input, setInput] = useState('');
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = parseMtPelerinAmount(input);

  const displayConfig = unit.type === 'fiat' ? buildFiatDisplayConfig(unit.currency, fiatCurrencies) : null;
  const rateOf = (id: string) => fiatRates.find((r) => r.coin === id)?.value ?? 0;
  const usdRate = rateOf('USD');
  // Units in a dollar, from the bitcoin rates. 0 until they load, which
  // offers no quick amounts.
  const scale = unit.type === 'sats'
    ? { unitsPerUsd: usdRate > 0 ? 100_000_000 / usdRate : 0, minUnit: MIN_SATS_QUICK_AMOUNT }
    : { unitsPerUsd: unit.currency === 'USD' ? 1 : usdRate > 0 ? rateOf(unit.currency) / usdRate : 0, minUnit: 1 };
  const quickAmounts = fixedQuickAmounts(scale, MT_PELERIN_QUICK_AMOUNTS_USD);

  const handleUnitChange = (index: number) => {
    setUnitIndex(index);
    setInput('');
    setError(null);
  };

  const handleAmountChange = (value: string) => {
    if (!/^\d*$/.test(value)) return;
    setInput(value);
    setError(null);
  };

  const handleContinue = async () => {
    if (amount === null) return;
    setIsOpening(true);
    try {
      await openBuyUrl(() => getMtPelerinUrl(wallet, amount, unit));
      onClose();
    } catch (e) {
      logger.error(LogCategory.SDK, 'Failed to open Mt Pelerin', { error: formatError(e) });
      setError(t('buy.mtPelerinOpenFailed'));
    } finally {
      setIsOpening(false);
    }
  };

  return (
    <>
      <DialogHeader title="Mt Pelerin" onClose={onClose} onBack={onBack} icon={mtPelerinHeaderIcon} />
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-spark-text-primary mb-2">{t('send.amount')}</label>
          <div className="relative">
            <input
              type="text"
              inputMode="numeric"
              enterKeyHint="done"
              value={input}
              onChange={(e) => handleAmountChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleContinue();
                }
              }}
              placeholder={unit.type === 'fiat' ? t('send.enterAmountIn', { currency: unit.currency }) : t('receive.enterAmountSats')}
              disabled={isOpening}
              className={`${AMOUNT_FIELD_CLASS} pe-16`}
              data-testid="mtpelerin-amount-input"
            />
            <CurrencySwitcher
              isTokenMode={unit.type === 'fiat'}
              tokenSymbol={displayConfig?.symbol ?? ''}
              onSwitch={() => handleUnitChange((unitIndex + 1) % units.length)}
              disabled={isOpening || units.length < 2}
            />
          </div>
        </div>

        <div className="flex gap-2">
          {quickAmounts.map((quickAmount) => (
            <button
              key={quickAmount}
              type="button"
              onClick={() => {
                setInput(String(quickAmount));
                setError(null);
              }}
              disabled={isOpening}
              className={`flex-1 py-2 rounded-lg text-sm font-mono font-medium transition-all ${
                input === String(quickAmount)
                  ? 'bg-spark-primary text-white'
                  : 'bg-transparent border border-spark-border text-spark-text-secondary hover:text-spark-text-primary hover:border-spark-border-light'
              }`}
            >
              {displayConfig ? <FiatAmount text={formatQuickAmount(quickAmount, displayConfig)} /> : <SatAmount sats={quickAmount} />}
            </button>
          ))}
        </div>

        <SimpleAlert variant="info" hideIcon>
          {isStableBalanceActive ? t('buy.mtPelerinArrivesUsdNote') : t('buy.mtPelerinArrivesBtcNote')}
        </SimpleAlert>

        <FormError error={error} />

        <PrimaryButton
          onClick={handleContinue}
          disabled={isOpening || amount === null}
          className="w-full"
          data-testid="mtpelerin-continue-button"
        >
          {isOpening ? <LoadingSpinner size="small" /> : t('actions.continue')}
        </PrimaryButton>
      </div>
    </>
  );
};

export default MtPelerinAmountStep;
