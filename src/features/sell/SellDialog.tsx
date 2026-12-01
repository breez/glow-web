import React, { useEffect, useState } from 'react';
import { BottomSheetCard, BottomSheetContainer } from '../../components/ui';
import { useWallet } from '../../contexts/WalletContext';
import { openPendingUrl } from '../../utils/externalLink';
import { formatError } from '../../utils/formatError';
import { logger, LogCategory } from '../../services/logger';
import MoonpayAmountStep from '../buy/MoonpayAmountStep';
import { fetchSellLimits, markSaleStarted, sellAmountError, sellRedirectUrl, type SellLimits } from './moonpaySell';

interface SellDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const SellDialog: React.FC<SellDialogProps> = ({ isOpen, onClose }) => {
  const wallet = useWallet();
  const [limits, setLimits] = useState<SellLimits | null>(null);

  useEffect(() => {
    if (isOpen) void fetchSellLimits().then(setLimits);
  }, [isOpen]);

  const sell = async (amount: bigint) => {
    try {
      await openPendingUrl(async () => {
        const { url } = await wallet.sellBitcoin({ type: 'moonpay', amount, redirectUrl: sellRedirectUrl() });
        markSaleStarted();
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
        <MoonpayAmountStep amountError={(amount) => sellAmountError(amount, limits)} onContinue={sell} onClose={onClose} />
      </BottomSheetCard>
    </BottomSheetContainer>
  );
};

export default SellDialog;
