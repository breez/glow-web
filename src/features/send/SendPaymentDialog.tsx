import React, { useEffect, useMemo, useState } from 'react';
import { DialogHeader, BottomSheetContainer, BottomSheetCard, PaymentInfoCard } from '../../components/ui';
import { SuccessActionContent } from '../../components/SuccessActionContent';
import { useWallet } from '../../contexts/WalletContext';
import { useContactsContext } from '../../contexts/ContactsContext';
import { paymentIdentifierLabel } from '../../hooks/useContacts';

import InputStep from './steps/InputStep';
import Bolt11Workflow from './workflows/Bolt11Workflow';
import BitcoinWorkflow from './workflows/BitcoinWorkflow';
import SparkWorkflow from './workflows/SparkWorkflow';
import LnurlWorkflow from './workflows/LnurlWorkflow';
import LnurlAuthWorkflow from './workflows/LnurlAuthWorkflow';
import LnurlWithdrawWorkflow, { LNURL_WITHDRAW_COMPLETION_TIMEOUT_SECS } from './workflows/LnurlWithdrawWorkflow';
import CrossChainWorkflow from './workflows/CrossChainWorkflow';
import AmountStep from './steps/AmountStep';
import ConfirmStep from './steps/ConfirmStep';
import ProcessingStep from './steps/ProcessingStep';
import ResultStep from './steps/ResultStep';
import ContactsSubView from './components/ContactsSubView';
import { setSendSheetOpen } from './sendSheetVisibility';
import { holdIdleLock } from '@/services/appLock';
import type { PrepareLnurlPayRequest, SuccessAction, SuccessActionProcessed } from '@breeztech/breez-sdk-spark';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';
import { ArrowUpIcon, ArrowDownIcon } from '@/components/Icons';
import { useSendPayment } from './hooks/useSendPayment';
import { getStoredSuccessAction, settleSendError } from './confirmSend';
import { getPaymentMethodName, getLnurlPayRequestDetails, getSendLightningAddress, getLnurlAuthRequestDetails, getLnurlWithdrawRequestDetails } from './utils';
import { useTranslation } from 'react-i18next';

interface SendPaymentDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialRawInput?: string | null;
  onScanQr?: () => void;
  onSuccessfulSend?: (lightningAddress?: string) => void;
}

const SendPaymentDialog: React.FC<SendPaymentDialogProps> = ({ isOpen, onClose, initialRawInput, onScanQr, onSuccessfulSend }) => {
  const { t } = useTranslation('common');
  const wallet = useWallet();
  const send = useSendPayment();
  const { findContactByAddress } = useContactsContext();
  const [showContactsView, setShowContactsView] = useState(false);
  const [selectedContactAddress, setSelectedContactAddress] = useState<string | null>(null);
  const [successAction, setSuccessAction] = useState<{ action: SuccessAction; processed?: SuccessActionProcessed } | null>(null);

  // Publish sheet visibility so the SDK event handler knows whether this
  // sheet is still around to report the payment outcome (it is dismissible
  // mid-send). Keyed on `isOpen`, not mount: WalletPage pre-mounts this
  // dialog closed, so a mount-scoped flag would read as open for the whole
  // session and suppress the outcome report it exists to trigger.
  useEffect(() => {
    if (!isOpen) return;
    setSendSheetOpen(true);
    return () => setSendSheetOpen(false);
  }, [isOpen]);

  // Hold the idle lock while the sheet is up: reading the recipient and
  // fee before confirming, and waiting out a payment in flight, are both
  // untouched screens, and locking there strands a send half-finished.
  useEffect(() => {
    if (!isOpen) return;
    return holdIdleLock();
  }, [isOpen]);

  // Parent (WalletPage) bumps `sendDialogSession` on every open and passes
  // it as `key`, so each open is a fresh mount: hooks re-init, useState
  // returns defaults, no reset-in-effect needed. We only need an effect
  // to consume `initialRawInput` on first mount.
  useEffect(() => {
    if (!initialRawInput) return;
    void (async () => {
      try {
        await send.processInput(initialRawInput);
      } catch (err) {
        logger.error(LogCategory.PAYMENT, 'Failed to process initial payment input', {
          error: formatError(err),
        });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRawInput]);

  // A successful send to a lightning address that isn't a contact yet, for
  // the save prompt. Keyed on whatever the destination RESOLVED to, not on
  // how it was entered: a scanned LNURL and the same address typed by hand
  // are one recipient (#366). Hence the address comes off the parsed input
  // rather than `rawInput`, which for an LNURL is the lnurl1... blob and for
  // a `lightning:` URI carries a scheme prefix, neither of which a contact
  // can be keyed on. Shares one resolver with the confirm step's display, so
  // the address that was shown is the address that gets saved.
  const lightningAddressForSave = useMemo(() => {
    if (send.paymentResult !== 'success') return undefined;
    const address = getSendLightningAddress(send.paymentInput);
    if (!address) return undefined;
    if (findContactByAddress(address)) return undefined;
    return address;
  }, [send.paymentResult, send.paymentInput, findContactByAddress]);

  const handleClose = () => {
    if (lightningAddressForSave) {
      onSuccessfulSend?.(lightningAddressForSave);
    }
    onClose();
  };

  // Back to the input step from a step that surfaces a prepare/amount error;
  // clear it so the stale message doesn't follow the user onto the input screen.
  const backToInput = () => {
    send.clearError();
    send.setCurrentStep('input');
  };

  const dialogTitle = send.currentStep === 'input'
    ? t('send.title')
    : getPaymentMethodName(send.paymentInput);

  // Same resolver as the save prompt, so a scanned LNURL names its recipient
  // (and matches an existing contact) instead of reading as an opaque blob.
  // `rawInput` would carry a `lightning:` prefix into both the label and the
  // contact lookup, which then misses.
  const recipientLabel = useMemo(() => {
    const address = getSendLightningAddress(send.paymentInput);
    if (!address) return undefined;
    const contact = findContactByAddress(address);
    return t('methods.payTo', { recipient: contact ? contact.name : paymentIdentifierLabel(address) });
  }, [send.paymentInput, findContactByAddress, t]);

  // The input step is always the send entry point, so it keeps the send icon
  // even when a scanned LNURL is still in paymentInput (e.g. after Back). Past
  // it, withdraw reads as a receive and a login moves no money at all.
  const workflowType = send.currentStep === 'input' ? null : send.paymentInput?.parsedInput.type;
  const headerIcon = workflowType === 'lnurlWithdraw' ? <ArrowDownIcon /> : workflowType === 'lnurlAuth' ? undefined : <ArrowUpIcon />;

  const lnurlPayDetails = getLnurlPayRequestDetails(send.paymentInput);
  const lnurlAuthDetails = getLnurlAuthRequestDetails(send.paymentInput);
  const lnurlWithdrawDetails = getLnurlWithdrawRequestDetails(send.paymentInput);

  // Prepare can fail before producing a response (e.g. insufficient funds on a
  // fixed-amount payment). With no response and no LNURL workflow to render, show
  // the error on the confirm step with the send action disabled, rather than a
  // blank step. Only read inside the workflow-step block below.
  const prepareFailed = !send.prepareResponse && !lnurlPayDetails && !lnurlAuthDetails && !lnurlWithdrawDetails && !!send.error;

  return (
    <BottomSheetContainer isOpen={isOpen} onClose={handleClose} showBackdrop>
      <BottomSheetCard>
        <div className="relative overflow-x-clip">
          {/* Contacts sub-view — slides in from right */}
          <div
            className={`transition-all duration-200 ease-out ${
              showContactsView
                ? 'relative opacity-100 translate-x-0'
                : 'absolute inset-0 opacity-0 translate-x-full rtl:-translate-x-full pointer-events-none'
            }`}
          >
            {showContactsView && (
              <ContactsSubView
                onBack={() => setShowContactsView(false)}
                onSelect={(address) => {
                  setShowContactsView(false);
                  setSelectedContactAddress(address);
                }}
              />
            )}
          </div>

          {/* Main send view — slides out to left */}
          <div
            className={`transition-all duration-200 ease-out ${
              showContactsView
                ? 'absolute inset-0 opacity-0 -translate-x-full rtl:translate-x-full pointer-events-none'
                : 'relative opacity-100 translate-x-0'
            }`}
          >
            <DialogHeader
              title={dialogTitle}
              onClose={handleClose}
              icon={headerIcon}
            />

            {send.currentStep === 'input' && (
              <InputStep
                // Remount on contact-selection change so InputStep
                // lazy-inits from the latest props.
                key={`input-${selectedContactAddress ?? ''}`}
                // `initialRawInput` seeds the field at mount so a scan or link
                // that fails to parse still shows what came in.
                paymentInput={send.paymentInput?.rawInput || initialRawInput || ''}
                selectedContactAddress={selectedContactAddress}
                isLoading={send.isLoading}
                error={send.error}
                onClearError={send.clearError}
                onContinue={(input) => send.processInput(input)}
                onScanQr={onScanQr}
                onOpenContacts={() => {
                  setSelectedContactAddress(null);
                  setShowContactsView(true);
                }}
              />
            )}

            {send.currentStep === 'amount' && (
              <AmountStep
                paymentInput={send.paymentInput?.rawInput || ''}
                amount={send.amount}
                balanceSats={send.balanceSats}
                tokenBalance={send.tokenBalance}
                isLoading={send.isLoading}
                error={send.error}
                onBack={backToInput}
                onNext={send.onAmountNext}
                amountFirst={send.paymentInput?.parsedInput.type === 'crossChainAddress'}
              />
            )}

            {send.currentStep === 'workflow' && (
              <>
                {send.prepareResponse && send.prepareResponse.paymentMethod.type === 'bolt11Invoice' && (
                  <Bolt11Workflow
                    method={send.prepareResponse.paymentMethod}
                    amountSats={send.prepareResponse.amount}
                    feesIncluded={send.feesIncluded}
                    conversionEstimate={send.prepareResponse.conversionEstimate}
                    balanceSats={send.balanceSats}
                    tokenBalance={send.tokenBalance}
                    onBack={() => send.setCurrentStep('input')}
                    onSend={send.handleSend}
                  />
                )}
                {send.prepareResponse && send.prepareResponse.paymentMethod.type === 'bitcoinAddress' && (
                  <BitcoinWorkflow
                    method={send.prepareResponse.paymentMethod}
                    amountSats={send.prepareResponse.amount}
                    feesIncluded={send.feesIncluded}
                    conversionEstimate={send.prepareResponse.conversionEstimate}
                    balanceSats={send.balanceSats}
                    tokenBalance={send.tokenBalance}
                    onBack={() => send.setCurrentStep(send.amountFixed ? 'input' : 'amount')}
                    onSend={send.handleSend}
                  />
                )}
                {send.prepareResponse && send.prepareResponse.paymentMethod.type === 'sparkAddress' && (
                  <SparkWorkflow
                    method={send.prepareResponse.paymentMethod}
                    amountSats={send.prepareResponse.amount}
                    feesIncluded={send.feesIncluded}
                    conversionEstimate={send.prepareResponse.conversionEstimate}
                    balanceSats={send.balanceSats}
                    tokenBalance={send.tokenBalance}
                    onBack={() => send.setCurrentStep('input')}
                    onSend={send.handleSend}
                  />
                )}
                {lnurlPayDetails && (
                  <LnurlWorkflow
                    parsed={lnurlPayDetails}
                    recipientLabel={recipientLabel}
                    balanceSats={send.balanceSats}
                    tokenBalance={send.tokenBalance}
                    onBack={() => send.setCurrentStep('input')}
                    onRun={send.handleRun}
                    onPrepare={async (prepareRequest: PrepareLnurlPayRequest) => {
                      return await wallet.prepareLnurlPay(prepareRequest);
                    }}
                    onPay={async (prepareResponse) => {
                      // The SDK takes no idempotency key for a pay through a
                      // conversion, so only a plain pay can be looked up later.
                      const paymentId = prepareResponse.conversionEstimate ? undefined : crypto.randomUUID();
                      let processed: SuccessActionProcessed | undefined;
                      try {
                        processed = (await wallet.lnurlPay({ prepareResponse, idempotencyKey: paymentId })).successAction;
                      } catch (err) {
                        if (!paymentId) throw err;
                        await settleSendError(wallet, paymentId, err, {
                          invoice: prepareResponse.invoiceDetails.invoice.bolt11,
                          amountSats: prepareResponse.amountSats,
                          lnAddress: prepareResponse.payRequest.address,
                          description: prepareResponse.comment,
                        });
                        processed = await getStoredSuccessAction(wallet, paymentId);
                      }
                      if (prepareResponse.successAction) {
                        setSuccessAction({ action: prepareResponse.successAction, processed });
                      }
                    }}
                  />
                )}
                {lnurlAuthDetails && (
                  <LnurlAuthWorkflow
                    parsed={lnurlAuthDetails}
                    onBack={() => send.setCurrentStep('input')}
                    onAuth={(requestData) => wallet.lnurlAuth(requestData)}
                    onClose={handleClose}
                  />
                )}
                {lnurlWithdrawDetails && (
                  <LnurlWithdrawWorkflow
                    parsed={lnurlWithdrawDetails}
                    onBack={() => send.setCurrentStep('input')}
                    onWithdraw={(amountSats) =>
                      wallet.lnurlWithdraw({
                        amountSats,
                        withdrawRequest: lnurlWithdrawDetails,
                        completionTimeoutSecs: LNURL_WITHDRAW_COMPLETION_TIMEOUT_SECS,
                      })
                    }
                    onDone={handleClose}
                  />
                )}
                {prepareFailed && (
                  <ConfirmStep
                    amountSats={/^\d+$/.test(send.amount) ? BigInt(send.amount) : null}
                    feesSat={null}
                    balanceSats={send.balanceSats}
                    tokenBalance={send.tokenBalance}
                    error={send.error}
                    isLoading={false}
                    disableConfirm
                    onBack={backToInput}
                    onConfirm={() => {}}
                  />
                )}
                {send.paymentInput?.parsedInput.type === 'crossChainAddress' && (
                  <CrossChainWorkflow
                    addressDetails={send.paymentInput.parsedInput}
                    amountSats={parseInt(send.amount) || 0}
                    feesIncluded={send.feesIncluded}
                    tokenIdentifier={send.tokenIdentifier}
                    onBack={send.backToAmount}
                    onRun={send.handleRun}
                  />
                )}
              </>
            )}

            {send.currentStep === 'processing' && (
              <ProcessingStep processingPhase={send.processingPhase} />
            )}

            {send.currentStep === 'result' && (
              <ResultStep
                result={send.paymentResult ?? 'failure'}
                error={send.error}
                onClose={handleClose}
              >
                {successAction && (
                  <PaymentInfoCard compact>
                    <SuccessActionContent {...successAction} />
                  </PaymentInfoCard>
                )}
              </ResultStep>
            )}
          </div>
        </div>
      </BottomSheetCard>
    </BottomSheetContainer>
  );
};

export default SendPaymentDialog;
