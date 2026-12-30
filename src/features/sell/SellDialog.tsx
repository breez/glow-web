import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BottomSheetCard, BottomSheetContainer } from '../../components/ui';
import { useWallet, useWalletInfo } from '../../contexts/WalletContext';
import { useFiatData } from '../../contexts/FiatDataContext';
import { useStableBalance } from '../../contexts/StableBalanceContext';
import { formatError } from '../../utils/formatError';
import { logger, LogCategory } from '../../services/logger';
import MoonpayAmountStep from '../buy/MoonpayAmountStep';
import { openBuyUrl } from '../buy/openBuyUrl';
import { sellErrorText } from './sellErrors';
import { fetchSellLimits, markSaleStarted, sellableUsd, sellAmountError, sellRedirectUrl, type SellLimits } from './moonpaySell';

interface SellDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const SellDialog: React.FC<SellDialogProps> = ({ isOpen, onClose }) => {
  const { t } = useTranslation('common');
  const wallet = useWallet();
  const walletInfo = useWalletInfo();
  const { tokenIdentifier } = useStableBalance();
  const { fiatRates } = useFiatData();
  const balance = sellableUsd(walletInfo, tokenIdentifier, fiatRates.find((r) => r.coin === 'USD')?.value);
  const [limits, setLimits] = useState<SellLimits | null>(null);

  useEffect(() => {
    if (isOpen) void fetchSellLimits().then(setLimits);
  }, [isOpen]);

  const sell = async (amount: bigint) => {
    try {
      await openBuyUrl(async () => {
        const { url } = await wallet.sellBitcoin({ type: 'moonpay', amount, redirectUrl: sellRedirectUrl() });
        markSaleStarted(url);
        return url;
      });
    } catch (e) {
      logger.error(LogCategory.SDK, 'Failed to open MoonPay sell', { error: formatError(e) });
      throw e;
    }
  };

  return (
    <BottomSheetContainer isOpen={isOpen} onClose={onClose} showBackdrop>
      <BottomSheetCard>
        <MoonpayAmountStep
          title={t('sell.title')}
          amountError={(amount) => sellAmountError(amount, limits, balance)}
          onContinue={sell}
          openErrorText={sellErrorText}
          note={t('sell.payoutNote')}
          onClose={onClose}
        />
      </BottomSheetCard>
    </BottomSheetContainer>
  );
};

export default SellDialog;
