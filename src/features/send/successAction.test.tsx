import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { BreezSdk, InputType, SuccessAction, SuccessActionProcessed } from '@breeztech/breez-sdk-spark';
import { WalletProvider, WalletInfoProvider, WalletStatusProvider } from '@/contexts/WalletContext';
import { ContactsProvider } from '@/contexts/ContactsContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { StableBalanceProvider } from '@/contexts/StableBalanceContext';
import { createMockClient, createMockPayment } from '@/test/mocks/mockWalletApi';
import { waitForSheetOpen } from '@/test/utils/waitForSheetOpen';
import { clearUnconfirmedSends } from '@/services/unconfirmedSends';
import SendPaymentDialog from './SendPaymentDialog';

const ADDRESS = 'shop@example.com';

const payRequest = {
  callback: 'https://example.com/lnurl',
  minSendable: 1000,
  maxSendable: 100_000_000,
  metadataStr: '[["text/plain","coffee"]]',
  commentAllowed: 0,
  domain: 'example.com',
  url: 'https://example.com/lnurl',
  address: ADDRESS,
};

const encrypted: SuccessAction = {
  type: 'aes',
  data: { description: 'Your voucher code', ciphertext: 'c2VjcmV0', iv: 'aXY=' },
};
const decrypted: SuccessActionProcessed = {
  type: 'aes',
  result: { type: 'decrypted', data: { description: 'Your voucher code', plaintext: 'GLOW-1234' } },
};

/** Pays a Lightning address whose service answers with `action`. */
async function pay(action: SuccessAction | undefined, setUp: (client: BreezSdk) => void) {
  const client = createMockClient() as unknown as BreezSdk;
  client.parse = vi.fn().mockResolvedValue({ type: 'lightningAddress', address: ADDRESS, payRequest } as unknown as InputType);
  client.listContacts = vi.fn().mockResolvedValue([]);
  client.prepareLnurlPay = vi.fn().mockResolvedValue({
    amountSats: 1000,
    payRequest,
    feeSats: 1,
    invoiceDetails: { invoice: { bolt11: 'lnbc1test' } },
    successAction: action,
  });
  setUp(client);

  render(
    <ToastProvider>
      <WalletProvider client={client} isConnected>
        <WalletInfoProvider walletInfo={{ balanceSats: 500_000 } as never}>
          <WalletStatusProvider hasPendingConversion={false}>
            <FiatDataProvider>
              <StableBalanceProvider>
                <ContactsProvider>
                  <SendPaymentDialog isOpen onClose={vi.fn()} />
                </ContactsProvider>
              </StableBalanceProvider>
            </FiatDataProvider>
          </WalletStatusProvider>
        </WalletInfoProvider>
      </WalletProvider>
    </ToastProvider>,
  );
  await waitForSheetOpen();

  fireEvent.change(await screen.findByTestId('payment-input'), { target: { value: ADDRESS } });
  fireEvent.click(screen.getByTestId('continue-button'));
  fireEvent.change(await screen.findByPlaceholderText(/Between/i), { target: { value: '1000' } });
  fireEvent.click(screen.getByText('Continue'));
  fireEvent.click(await screen.findByTestId('send-confirm-button'));
}

const paid = (successAction?: SuccessActionProcessed) => (client: BreezSdk) => {
  client.lnurlPay = vi.fn().mockResolvedValue({ payment: createMockPayment('send'), successAction });
};

/** The response is lost, and the sync finds the payment with `status`. */
const lostResponse = (status: 'completed' | 'pending') => (client: BreezSdk) => {
  client.lnurlPay = vi.fn().mockRejectedValue(new Error('network error: load failed'));
  client.getPayment = vi.fn().mockResolvedValue({
    payment: createMockPayment('send', {
      status,
      details: {
        type: 'lightning',
        invoice: 'lnbc1test',
        destinationPubkey: '02abc',
        htlcDetails: { paymentHash: 'hash', expiryTime: 0, status: 'preimageShared' },
        lnurlPayInfo: { rawSuccessAction: encrypted, processedSuccessAction: decrypted },
      },
    }),
  });
};

describe('the service message on the Payment Sent screen', () => {
  afterEach(() => clearUnconfirmedSends());

  it('shows a plain message', async () => {
    const message = { type: 'message' as const, data: { message: 'Your bike is unlocked' } };
    await pay(message, paid(message));

    expect(await screen.findByTestId('payment-success')).toHaveTextContent('Your bike is unlocked');
  });

  it('shows a decrypted message under its title', async () => {
    await pay(encrypted, paid(decrypted));

    const result = await screen.findByTestId('payment-success');
    expect(result).toHaveTextContent('Your voucher code');
    expect(result).toHaveTextContent('GLOW-1234');
  });

  it('shows the message of a payment whose response was lost', async () => {
    await pay(encrypted, lostResponse('completed'));

    expect(await screen.findByTestId('payment-success')).toHaveTextContent('GLOW-1234');
  });

  it('shows no message while the payment is unconfirmed', async () => {
    await pay(encrypted, lostResponse('pending'));

    expect(await screen.findByTestId('payment-unconfirmed')).not.toHaveTextContent('Your voucher code');
  });

  it('adds nothing when the service sent no message', async () => {
    await pay(undefined, paid());

    const result = await screen.findByTestId('payment-success');
    expect(result.querySelector('.divide-y')).toBeNull();
  });
});
