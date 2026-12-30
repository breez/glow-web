import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LnurlPayInfo } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { ContactsProvider } from '@/contexts/ContactsContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { StableBalanceProvider } from '@/contexts/StableBalanceContext';
import { createMockClient, createMockPayment } from '@/test/mocks/mockWalletApi';
import PaymentDetailsDialog from './PaymentDetailsDialog';

const encrypted = (description = 'Your voucher code'): LnurlPayInfo => ({
  lnAddress: 'shop@example.com',
  rawSuccessAction: { type: 'aes', data: { description, ciphertext: 'c2VjcmV0', iv: 'aXY=' } },
});

function renderDetails(lnurlPayInfo: LnurlPayInfo) {
  const payment = createMockPayment('send', {
    method: 'lightning',
    details: {
      type: 'lightning',
      invoice: 'lnbc1',
      destinationPubkey: '02abc',
      htlcDetails: { paymentHash: 'hash', expiryTime: 0, status: 'preimageShared' },
      lnurlPayInfo,
    },
  });
  render(
    <WalletProvider client={createMockClient()} isConnected>
      <FiatDataProvider>
        <StableBalanceProvider>
          <ContactsProvider>
            <PaymentDetailsDialog optionalPayment={payment} onClose={vi.fn()} />
          </ContactsProvider>
        </StableBalanceProvider>
      </FiatDataProvider>
    </WalletProvider>
  );
}

describe('PaymentDetailsDialog success action', () => {
  it('shows the description and the text of a decrypted message', () => {
    renderDetails({
      ...encrypted(),
      processedSuccessAction: {
        type: 'aes',
        result: { type: 'decrypted', data: { description: 'Your voucher code', plaintext: 'GLOW-1234' } },
      },
    });

    expect(screen.getByText('Your voucher code')).toBeInTheDocument();
    expect(screen.getByText('GLOW-1234')).toBeInTheDocument();
    expect(screen.getByLabelText('Copy Message')).toBeInTheDocument();
    expect(screen.queryByText('aes')).toBeNull();
  });

  it('says so when the message could not be decrypted', () => {
    renderDetails({
      ...encrypted(),
      processedSuccessAction: { type: 'aes', result: { type: 'errorStatus', reason: 'bad padding' } },
    });

    expect(screen.getByText('Your voucher code')).toBeInTheDocument();
    expect(screen.getByText('Could not be read')).toBeInTheDocument();
    expect(screen.queryByText(/bad padding/)).toBeNull();
  });

  it('shows only the description while the payment is still pending', () => {
    renderDetails(encrypted());

    expect(screen.getByText('Your voucher code')).toBeInTheDocument();
    expect(screen.queryByText('Message')).toBeNull();
  });

  it('collapses a description too long for its row', () => {
    const description = 'The voucher code for the coffee you ordered today';
    renderDetails(encrypted(description));

    expect(screen.queryByText(description)).toBeNull();
    fireEvent.click(screen.getByText('Success Action'));
    expect(screen.getByText(description)).toBeInTheDocument();
  });

  it('still shows a plain message and a link', () => {
    const message = { type: 'message' as const, data: { message: 'Thank you!' } };
    renderDetails({ rawSuccessAction: message, processedSuccessAction: message });
    expect(screen.getAllByText('Thank you!')).toHaveLength(1);

    const url = {
      type: 'url' as const,
      data: { description: 'Your order', url: 'https://example.com/1', matchesCallbackDomain: true },
    };
    renderDetails({ rawSuccessAction: url, processedSuccessAction: url });
    expect(screen.getAllByText('https://example.com/1')).toHaveLength(1);
  });
});
