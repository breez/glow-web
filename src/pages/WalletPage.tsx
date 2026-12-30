import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useWallet } from '../contexts/WalletContext';
import { useToast } from '../contexts/ToastContext';
import { logger, LogCategory } from '@/services/logger';
import CollapsingWalletHeader from '../components/CollapsingWalletHeader';
import SideMenu from '../components/SideMenu';
import TransactionList from '../components/TransactionList';
import PullToRefresh from '../components/PullToRefresh';
import { GetInfoResponse, Payment, DepositInfo, Network } from '@breeztech/breez-sdk-spark';
import { ArrowUpIcon, QrCodeIcon, ArrowDownIcon } from '../components/Icons';
import { mergeDepositsWithTransactions, ExtendedPayment, isUnclaimedDepositPayment } from '@/utils/depositHelpers';
import SendPaymentDialog from '../features/send/SendPaymentDialog';
import ReceivePaymentDialog from '../features/receive/ReceivePaymentDialog';
import QrScannerDialog from '../components/QrScannerDialog';
import PaymentDetailsDialog from '../components/PaymentDetailsDialog';
import { useLatest } from '../hooks/useLatest';
import UnclaimedDepositDetailsPage from './UnclaimedDepositDetailsPage';
import SaveContactDialog from '../features/send/components/SaveContactDialog';
import BuyBitcoinDialog from '../features/buy/BuyBitcoinDialog';
import SellDialog from '../features/sell/SellDialog';
import SellDepositSheet from '../features/sell/SellDepositSheet';
import {
  isSellAvailable,
  isSellRedirect,
  keepDepositIfNone,
  parseSellRedirect,
  unfinishedDeposit,
  type SellDeposit,
} from '../features/sell/moonpaySell';
import { getBuyProviderSettings, filterProvidersByNetwork, filterProvidersByPlatform } from '../services/settings';
import { useCashAppInstalled } from '../hooks/useCashAppInstalled';
import {
  bumpTxidOf,
  exitGroupTitle,
  recoveryEntryId,
  unilateralExitEntries,
  type UnilateralExitEntry,
} from '../features/unilateral-exit/listEntries';
import { ArchivedExitDialog } from '../features/unilateral-exit/ArchivedExitDialog';
import { TrackerView } from '../features/unilateral-exit/TrackerView';
import type { ExitMode } from '../features/unilateral-exit/model/plan';
import { BottomSheetCard, BottomSheetContainer, DialogHeader } from '../components/ui';
import { useUnilateralExitEngineState } from '../features/unilateral-exit/hooks/useUnilateralExitEngineLifecycle';
import { useStatusBarColor } from '../hooks/useStatusBarColor';
import { paymentIdentifierLabel } from '../hooks/useContacts';
import { STATUS_BAR_WALLET_GLASS } from '../utils/statusBarManager';
import { onDeepLink } from '../utils/deepLink';
import { useTranslation } from 'react-i18next';

interface WalletPageProps {
  walletInfo: GetInfoResponse | null;
  transactions: Payment[];
  unclaimedDeposits: DepositInfo[];
  refreshWalletData: (showLoading?: boolean) => Promise<boolean>;
  isSyncing: boolean;
  error: string | null;
  onClearError: () => void;
  onLogout: () => void;
  hasRejectedDeposits: boolean;
  onOpenGetRefund: (source?: 'menu' | 'icon') => void;
  onOpenSettings: () => void;
  /**
   * `recover` opens it on the funds outside the balance. `bumpTxid` opens it
   * on a new fee for that kept co-signed recovery.
   */
  onOpenUnilateralExit: (mode?: ExitMode, bumpTxid?: string) => void;
  network?: Network;
  onDepositChanged?: () => void;
}

const WalletPage: React.FC<WalletPageProps> = ({
  walletInfo,
  transactions,
  unclaimedDeposits,
  refreshWalletData,
  isSyncing,
  onLogout,
  hasRejectedDeposits,
  onOpenGetRefund,
  onOpenSettings,
  onOpenUnilateralExit,
  network,
  onDepositChanged,
}) => {
  const { t } = useTranslation('common');
  const wallet = useWallet();
  const { showToast } = useToast();

  // Tint the native system bars to the wallet page glass effective
  // color so the CollapsingWalletHeader glassmorphism reads as a
  // continuous surface with the status bar. Other pages (drawer,
  // slide-ins, landing) push spark-surface on top of this via the
  // same manager, and their pop restores #13131d when they close.
  useStatusBarColor(STATUS_BAR_WALLET_GLASS);

  const [scrollProgress, setScrollProgress] = useState<number>(0);
  const [isSendDialogOpen, setIsSendDialogOpen] = useState(false);
  const [isReceiveDialogOpen, setIsReceiveDialogOpen] = useState(false);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [scannerOpenedFromSend, setScannerOpenedFromSend] = useState(false);
  const [tappedPayment, setTappedPayment] = useState<Payment | null>(null);
  // Resolved against the live list so a payment that changes while its sheet
  // is open (a cross-chain receive picking up its conversion info after it
  // lands) is shown as it is now. The tap keeps the sheet up if a refresh
  // pages the row out.
  const selectedPayment = tappedPayment
    ? transactions.find(p => p.id === tappedPayment.id) ?? tappedPayment
    : null;
  const [selectedExitId, setSelectedExitId] = useState<string | null>(null);
  // The outpoint, not the record: held as a copy the deposit's maturity, fee
  // error and claim status all freeze at tap time, and the sheet spends its
  // life offering routes for a state the deposit has already left.
  const [selectedOutpoint, setSelectedOutpoint] = useState<string | null>(null);
  const selectedDeposit = selectedOutpoint
    ? unclaimedDeposits.find(d => `${d.txid}:${d.vout}` === selectedOutpoint) ?? null
    : null;
  const [paymentInput, setPaymentInput] = useState<string | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isBuyBitcoinOpen, setIsBuyBitcoinOpen] = useState(false);
  const cashAppInstalled = useCashAppInstalled();
  // Computed per render (cheap in-memory read) so the Buy button's
  // visibility is fresh after any return from Settings; a memo keyed
  // on menu state went stale when providers changed under an overlay.
  const enabledBuyProviders = filterProvidersByPlatform(
    filterProvidersByNetwork(getBuyProviderSettings(), network),
    cashAppInstalled,
  );
  const [saveContactAddress, setSaveContactAddress] = useState<string | null>(null);
  // Bump these on each open so each dialog remounts and lazy-inits its
  // state, instead of relying on a reset-in-effect inside the dialog.
  const [saveContactSession, setSaveContactSession] = useState(0);
  const [sendDialogSession, setSendDialogSession] = useState(0);
  const [receiveDialogSession, setReceiveDialogSession] = useState(0);
  const [buyBitcoinSession, setBuyBitcoinSession] = useState(0);
  const [isSellOpen, setIsSellOpen] = useState(false);
  const [sellSession, setSellSession] = useState(0);
  const [sellReturn, setSellReturn] = useState<{ deposit: SellDeposit | null; reopened?: boolean } | null>(null);

  const openSendDialog = useCallback(() => {
    setSendDialogSession(s => s + 1);
    setIsSendDialogOpen(true);
  }, []);
  const openReceiveDialog = useCallback(() => {
    setReceiveDialogSession(s => s + 1);
    setIsReceiveDialogOpen(true);
  }, []);
  const openBuyBitcoinDialog = useCallback(() => {
    setBuyBitcoinSession(s => s + 1);
    setIsBuyBitcoinOpen(true);
  }, []);
  const startNewSale = () => {
    setSellSession(s => s + 1);
    setIsSellOpen(true);
  };
  // A sale that still waits for its USDC comes before a new one.
  const openSell = () => {
    const deposit = unfinishedDeposit();
    if (deposit) setSellReturn({ deposit, reopened: true });
    else startNewSale();
  };
  const closeSellDeposit = () => {
    setSellReturn(null);
    void refreshWalletData(false);
  };

  const transactionsContainerRef = useRef<HTMLDivElement>(null);

  // A forced sync rather than the 60s timer's, so a deposit sent from another
  // device shows at once. The synced event it fires refreshes the list.
  const syncNow = useCallback(async () => {
    try {
      await wallet.syncWallet({});
    } catch (e) {
      logger.warn(LogCategory.SDK, 'Pull to refresh failed', { error: e instanceof Error ? e.message : String(e) });
    }
  }, [wallet]);

  const exitState = useUnilateralExitEngineState();
  const recoverableSat = walletInfo?.recoverableFundsSats ?? 0;
  const exitEntries = useMemo(() => unilateralExitEntries(exitState, recoverableSat), [exitState, recoverableSat]);
  const selectedExit = exitState.archive.find(exit => exit.id === selectedExitId) ?? null;
  // Closes by itself once the recovery lands and moves to the archive.
  const [selectedRecoveryId, setSelectedRecoveryId] = useState<string | null>(null);
  const selectedRecovery = exitState.recoveries.find(r => recoveryEntryId(r) === selectedRecoveryId) ?? null;
  const bumpTxid = selectedRecovery && bumpTxidOf(selectedRecovery);
  const handleExitSelected = useCallback((entry: UnilateralExitEntry) => {
    if (entry.kind === 'archived') setSelectedExitId(entry.id);
    // A kept recovery is followed on its own tracker, not the exit flow's.
    else if (entry.kind === 'recovery') setSelectedRecoveryId(entry.id);
    else onOpenUnilateralExit(entry.kind === 'recoverable' ? 'recover' : undefined);
  }, [onOpenUnilateralExit]);

  // Refs for dialog states to use in stable callbacks (advanced-event-handler-refs optimization)
  const dialogStateRef = useLatest({ isSendDialogOpen, isReceiveDialogOpen, selectedPayment, selectedDeposit });
  const collapseThreshold = 100;

  const handleScroll = useCallback(() => {
    if (transactionsContainerRef.current) {
      const scrollTop = transactionsContainerRef.current.scrollTop;
      const progress = Math.min(1, scrollTop / collapseThreshold);
      setScrollProgress(progress);
    }
  }, [collapseThreshold]);

  const handlePaymentSelected = useCallback((payment: Payment | ExtendedPayment) => {
    // Use ref to check dialog states without adding to dependencies
    const { isSendDialogOpen, isReceiveDialogOpen, selectedPayment, selectedDeposit } = dialogStateRef.current;

    // If any dialog is open, just close it without opening payment details
    if (isSendDialogOpen || isReceiveDialogOpen || selectedPayment || selectedDeposit) {
      setIsSendDialogOpen(false);
      setIsReceiveDialogOpen(false);
      setTappedPayment(null);
      setSelectedOutpoint(null);
      return;
    }

    // Check if this is an unclaimed deposit
    if (isUnclaimedDepositPayment(payment) && payment.depositInfo) {
      // Open deposit details dialog
      setSelectedOutpoint(`${payment.depositInfo.txid}:${payment.depositInfo.vout}`);
    } else {
      // Open regular payment details
      setTappedPayment(payment);
    }
  }, [dialogStateRef]);

  const handlePaymentDetailsClose = useCallback(() => {
    setTappedPayment(null);
  }, []);

  const handleDepositDetailsClose = useCallback(() => {
    setSelectedOutpoint(null);
  }, []);

  const handleDepositChanged = useCallback(async () => {
    setSelectedOutpoint(null);
    onDepositChanged?.();
    await refreshWalletData(false);
  }, [onDepositChanged, refreshWalletData]);

  // The same refresh without standing the sheet down, for a deposit whose
  // record moved while the user is still looking at it.
  const handleDepositRefreshed = useCallback(async () => {
    onDepositChanged?.();
    await refreshWalletData(false);
  }, [onDepositChanged, refreshWalletData]);

  const handleSuccessfulSend = useCallback((lightningAddress?: string) => {
    if (lightningAddress) {
      setTimeout(() => {
        showToast('info', t('wallet.saveAsContact'), paymentIdentifierLabel(lightningAddress), {
          label: t('actions.save'),
          onClick: () => {
            setSaveContactSession(s => s + 1);
            setSaveContactAddress(lightningAddress);
          },
        });
      }, 500);
    }
  }, [showToast, t]);

  const handleSendDialogClose = useCallback(() => {
    setIsSendDialogOpen(false);
    setPaymentInput(null);
    refreshWalletData(false);
  }, [refreshWalletData]);

  const handleReceiveDialogClose = useCallback(() => {
    setIsReceiveDialogOpen(false);
    refreshWalletData(false);
  }, [refreshWalletData]);

  const handleQrScannerClose = useCallback(() => {
    setIsQrScannerOpen(false);
    // If scanner was opened from Send dialog, reopen it
    if (scannerOpenedFromSend) {
      setScannerOpenedFromSend(false);
      openSendDialog();
    }
  }, [scannerOpenedFromSend, openSendDialog]);

  const handleScanFromSendDialog = useCallback(() => {
    setIsSendDialogOpen(false);
    setPaymentInput(null);
    setScannerOpenedFromSend(true);
    setIsQrScannerOpen(true);
  }, []);

  // A tapped lightning: / bitcoin: / lnurlp: / lnurlw: / keyauth: / glow: link
  // opens the send sheet on it. Unlike the QR path there is no pre-parse: the OS just
  // switched the user into Glow, so an unreadable link has to say so on screen
  // rather than land on the home page having apparently done nothing. The
  // sheet parses `initialRawInput` itself and surfaces its own error.
  // MoonPay's sell redirect opens the deposit instead. Anyone can link to that
  // path with their own address, so the sheet checks the sale with MoonPay first.
  useEffect(() => onDeepLink((input) => {
    if (isSellRedirect(input)) {
      const deposit = parseSellRedirect(input);
      if (deposit) keepDepositIfNone(deposit);
      // The deposit is kept, so a reload needn't open the sheet again.
      if (isSellRedirect(window.location.href)) window.history.replaceState(null, '', '/');
      setSellReturn({ deposit });
      return;
    }
    setPaymentInput(input);
    openSendDialog();
  }), [openSendDialog]);

  const handleQrScan = async (data: string | null) => {
    if (!data) return;

    try {
      const parseResult = await wallet.parse(data);
      logger.debug(LogCategory.UI, 'Parsed QR result', {
        resultType: parseResult.type,
      });
      setIsQrScannerOpen(false);
      setScannerOpenedFromSend(false);
      setPaymentInput(data);
      openSendDialog();
    } catch (error) {
      logger.error(LogCategory.UI, 'Failed to parse QR code', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <div className="bleed-safe-x flex flex-col h-[calc(100dvh)] relative overflow-hidden">
      {/* Atmospheric background */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[500px] h-[300px] bg-gradient-radial from-spark-primary/15 via-spark-primary/5 to-transparent blur-3xl" />
        <div className="absolute bottom-1/4 right-0 w-[300px] h-[300px] bg-gradient-radial from-spark-primary/10 to-transparent blur-3xl" />
      </div>

      {/* Fixed header */}
      <div className="sticky top-0 z-10">
        <CollapsingWalletHeader
          walletInfo={walletInfo}
          scrollProgress={scrollProgress}
          onOpenMenu={() => setIsMenuOpen(true)}
          // Hidden when nothing is left to offer: no provider enabled in
          // Settings, or (on iOS) Cash App not installed.
          onOpenBuyBitcoin={enabledBuyProviders.length === 0 ? undefined : openBuyBitcoinDialog}
          onOpenSell={isSellAvailable(network) ? openSell : undefined}
          isSyncing={isSyncing}
          refreshWalletData={() => refreshWalletData(false)}
          hasRejectedDeposits={hasRejectedDeposits}
          onOpenGetRefund={() => onOpenGetRefund('icon')}
        />
      </div>

      {/* Scrollable transaction list */}
      <div
        ref={transactionsContainerRef}
        className="inset-safe-x grow overflow-y-auto relative z-0 scrollbar-hidden"
        onScroll={handleScroll}
      >
        <PullToRefresh scrollerRef={transactionsContainerRef} onRefresh={syncNow} />
        <TransactionList
          transactions={mergeDepositsWithTransactions(transactions, unclaimedDeposits)}
          onPaymentSelected={handlePaymentSelected}
          isSyncing={isSyncing}
          exitEntries={exitEntries}
          onExitSelected={handleExitSelected}
          exitGroupTitle={exitGroupTitle(exitState)}
        />
      </div>

      {/* Send Payment Dialog - always mounted for instant response */}
      <SendPaymentDialog
        key={`send-${sendDialogSession}`}
        isOpen={isSendDialogOpen}
        onClose={handleSendDialogClose}
        initialRawInput={paymentInput}
        onScanQr={handleScanFromSendDialog}
        onSuccessfulSend={handleSuccessfulSend}
      />

      {/* Receive Payment Dialog - always mounted for instant response */}
      <ReceivePaymentDialog
        key={`receive-${receiveDialogSession}`}
        isOpen={isReceiveDialogOpen}
        onClose={handleReceiveDialogClose}
      />

      {/* Buy Bitcoin Dialog */}
      <BuyBitcoinDialog
        key={`buy-${buyBitcoinSession}`}
        isOpen={isBuyBitcoinOpen}
        onClose={() => setIsBuyBitcoinOpen(false)}
        network={network}
      />

      <SellDialog key={`sell-${sellSession}`} isOpen={isSellOpen} onClose={() => setIsSellOpen(false)} />

      {sellReturn && (
        <SellDepositSheet
          key={sellReturn.deposit?.transactionId ?? 'none'}
          deposit={sellReturn.deposit}
          reopened={sellReturn.reopened}
          onClose={closeSellDeposit}
          onStartNew={() => {
            closeSellDeposit();
            startNewSale();
          }}
        />
      )}

      {/* QR Scanner Dialog */}
      {isQrScannerOpen && (
        <QrScannerDialog
          isOpen={isQrScannerOpen}
          onClose={handleQrScannerClose}
          onScan={handleQrScan}
        />
      )}

      {/* Payment Details Dialog */}
      {selectedPayment && (
        <PaymentDetailsDialog
          optionalPayment={selectedPayment}
          onClose={handlePaymentDetailsClose}
        />
      )}

      {selectedExit && (
        <ArchivedExitDialog
          exit={selectedExit}
          onClose={() => setSelectedExitId(null)}
          subtitle={selectedExit.mode === 'recover' ? t('exit.recovery') : undefined}
          exitedLabel={selectedExit.mode === 'recover' ? t('exit.fundsRecovered') : undefined}
        />
      )}

      {selectedRecovery && (
        <BottomSheetContainer isOpen onClose={() => setSelectedRecoveryId(null)}>
          <BottomSheetCard>
            <DialogHeader title={t('exit.recoverFunds')} onClose={() => setSelectedRecoveryId(null)} />
            <TrackerView
              plan={selectedRecovery}
              tipHeight={exitState.tipHeight}
              isAdvancing={false}
              mode="recover"
              // Closed first, so only the fee sheet is up.
              onRebuild={
                bumpTxid
                  ? () => {
                      setSelectedRecoveryId(null);
                      onOpenUnilateralExit('recover', bumpTxid);
                    }
                  : undefined
              }
            />
          </BottomSheetCard>
        </BottomSheetContainer>
      )}

      {/* Keyed on deposit identity so the page remounts on a new
          selection and lazy-inits its claim/fee state. */}
      {selectedDeposit && (
        <UnclaimedDepositDetailsPage
          key={`${selectedDeposit.txid}:${selectedDeposit.vout}`}
          deposit={selectedDeposit}
          onBack={handleDepositDetailsClose}
          onChanged={handleDepositChanged}
          onRefresh={handleDepositRefreshed}
        />
      )}

      {/* Bottom action bar - full width layout */}
      <div className="bottom-bar flex items-center z-30">
        {/* Send button */}
        <button
          onClick={openSendDialog}
          className="action-button action-button-send"
          data-testid="send-button"
        >
          <ArrowUpIcon />
          <span>{t('wallet.send')}</span>
        </button>

        {/* QR Scanner button - viewfinder style */}
        <button
          onClick={() => setIsQrScannerOpen(true)}
          className="qr-scanner-button"
          aria-label={t('a11y.scanQr')}
          data-testid="scan-button"
        >
          <span className="qr-corner qr-corner--tl" />
          <span className="qr-corner qr-corner--tr" />
          <span className="qr-corner qr-corner--bl" />
          <span className="qr-corner qr-corner--br" />
          <QrCodeIcon />
        </button>

        {/* Receive button */}
        <button
          onClick={openReceiveDialog}
          className="action-button action-button-receive"
          data-testid="receive-button"
        >
          <ArrowDownIcon />
          <span>{t('wallet.receive')}</span>
        </button>
      </div>

      {/* Save Contact Dialog */}
      <SaveContactDialog
        key={`save-contact-${saveContactSession}`}
        isOpen={!!saveContactAddress}
        lightningAddress={saveContactAddress || ''}
        onClose={() => setSaveContactAddress(null)}
      />

      {/* Side Menu */}
      <SideMenu
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        onLogout={onLogout}
        onOpenSettings={onOpenSettings}
        onOpenRefund={() => onOpenGetRefund('menu')}
        hasRejectedDeposits={hasRejectedDeposits}
      />
    </div>
  );
};

export default WalletPage;
