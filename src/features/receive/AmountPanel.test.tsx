import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { StableBalanceProvider } from '@/contexts/StableBalanceContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import { saveFiatSettings, setDisplayFiatCurrency } from '@/services/settings';
import { waitForSheetOpen } from '@/test/utils/waitForSheetOpen';
import AmountPanel from './AmountPanel';

// Mock rates put BTC at $100,000 and €92,000, so $1 = 1,000 sats.
async function renderAmountPanel(client?: BreezSdk) {
  const setAmountSats = vi.fn();
  const mockClient = client ?? createMockClient();
  render(
    <WalletProvider client={mockClient} isConnected>
      <FiatDataProvider>
        <StableBalanceProvider>
          <AmountPanel
            isOpen
            amountSats={null}
            setAmountSats={setAmountSats}
            setAmountDisplay={vi.fn()}
            description=""
            setDescription={vi.fn()}
            isLoading={false}
            error={null}
            onCreateInvoice={vi.fn()}
            onClose={vi.fn()}
            resetCount={0}
          />
        </StableBalanceProvider>
      </FiatDataProvider>
    </WalletProvider>
  );
  await waitForSheetOpen();
  return { setAmountSats, client: mockClient };
}

describe('AmountPanel fiat entry (no stable balance)', () => {
  afterEach(() => {
    saveFiatSettings({ selectedCurrencies: ['USD'] });
    setDisplayFiatCurrency('USD');
  });

  it('converts typed dollars to sats', async () => {
    const { setAmountSats } = await renderAmountPanel();

    // The switcher appears once the USD rate loads.
    fireEvent.click(await screen.findByRole('button', { name: '₿' }));
    fireEvent.change(screen.getByTestId('invoice-amount-input'), { target: { value: '5' } });

    await waitFor(() => expect(setAmountSats).toHaveBeenCalledWith(5000n));
  });

  it('denominates in the currency the balance header is showing', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD', 'EUR'] });
    // What the header writes when the user taps the balance to cycle to EUR.
    setDisplayFiatCurrency('EUR');
    const { setAmountSats } = await renderAmountPanel();

    fireEvent.click(await screen.findByRole('button', { name: '₿' }));
    fireEvent.change(screen.getByTestId('invoice-amount-input'), { target: { value: '5' } });

    // €5 at €92,000/BTC = 5,435 sats.
    await waitFor(() => expect(setAmountSats).toHaveBeenCalledWith(5435n));
    expect(screen.getByRole('button', { name: '€' })).toBeInTheDocument();
  });

  it('shows a placeholder without decimals for a currency without minor units', async () => {
    saveFiatSettings({ selectedCurrencies: ['JPY'] });
    setDisplayFiatCurrency('JPY');
    const client = createMockClient();
    client.listFiatCurrencies = vi.fn().mockResolvedValue({
      currencies: [{ id: 'JPY', info: { name: 'Japanese Yen', fractionSize: 0, symbol: { grapheme: '\u00a5' } } }],
    });
    client.listFiatRates = vi.fn().mockResolvedValue({ rates: [{ coin: 'JPY', value: 15000000 }] });
    await renderAmountPanel(client);

    fireEvent.click(await screen.findByRole('button', { name: '₿' }));

    expect(screen.getByTestId('invoice-amount-input')).toHaveAttribute('placeholder', '0');
  });

  it('steps through every enabled currency with a rate, then back to sats', async () => {
    // The mock has no GBP rate, so GBP is skipped.
    saveFiatSettings({ selectedCurrencies: ['USD', 'GBP', 'EUR'] });
    setDisplayFiatCurrency('EUR');
    const { setAmountSats } = await renderAmountPanel();

    fireEvent.click(await screen.findByRole('button', { name: '₿' }));
    fireEvent.click(screen.getByRole('button', { name: '€' }));
    fireEvent.change(screen.getByTestId('invoice-amount-input'), { target: { value: '5' } });
    await waitFor(() => expect(setAmountSats).toHaveBeenCalledWith(5000n));

    fireEvent.click(screen.getByRole('button', { name: '$' }));
    expect(screen.getByRole('button', { name: '₿' })).toBeInTheDocument();
    expect(screen.getByTestId('invoice-amount-input')).toHaveValue('');
  });

  it('falls back to the top of the list when that currency is deselected', async () => {
    setDisplayFiatCurrency('EUR');
    saveFiatSettings({ selectedCurrencies: ['USD'] });
    const { setAmountSats } = await renderAmountPanel();

    fireEvent.click(await screen.findByRole('button', { name: '₿' }));
    fireEvent.change(screen.getByTestId('invoice-amount-input'), { target: { value: '5' } });

    await waitFor(() => expect(setAmountSats).toHaveBeenCalledWith(5000n));
  });

  it('offers no fiat toggle while the rate has not loaded', async () => {
    const client = createMockClient({
      listFiatRates: vi.fn().mockResolvedValue({ rates: [] }),
    } as unknown as Partial<BreezSdk>);
    await renderAmountPanel(client);

    await waitFor(() => expect(client.listFiatRates).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '₿' })).toBeNull();
  });
});
