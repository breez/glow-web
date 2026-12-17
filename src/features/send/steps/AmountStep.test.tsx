import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BreezSdk, TokenMetadata } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { StableBalanceProvider } from '@/contexts/StableBalanceContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import AmountStep, { AmountStepProps } from './AmountStep';
import { saveFiatSettings, setDisplayFiatCurrency } from '@/services/settings';
import { USDB_TICKER, USDB_TOKEN_IDENTIFIER } from '@/constants/stableBalance';

// The mock rate makes a dollar 1,000 sats.
function renderAmountStep(props: Partial<AmountStepProps> = {}, client?: BreezSdk) {
  const onNext = vi.fn();
  const mockClient = client ?? createMockClient();
  render(
    <WalletProvider client={mockClient} isConnected>
      <FiatDataProvider>
        <StableBalanceProvider>
          <AmountStep
            paymentInput="spark1test"
            amount=""
            balanceSats={100000}
            isLoading={false}
            error={null}
            onBack={vi.fn()}
            onNext={onNext}
            {...props}
          />
        </StableBalanceProvider>
      </FiatDataProvider>
    </WalletProvider>
  );
  return { onNext, client: mockClient };
}

describe('AmountStep USD entry (no stable balance)', () => {
  it('starts in sats and continues with a sats amount', async () => {
    const { onNext } = renderAmountStep();

    const input = screen.getByTestId('amount-input');
    expect(input).toHaveAttribute('placeholder', 'Enter amount in sats');

    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(onNext).toHaveBeenCalledWith(1500n, false));
  });

  it('toggles to USD and converts the typed dollars to sats', async () => {
    const { onNext } = renderAmountStep();

    // The switcher appears once the USD rate loads.
    const switcher = await screen.findByRole('button', { name: '₿' });
    fireEvent.click(switcher);

    const input = screen.getByTestId('amount-input');
    expect(input).toHaveAttribute('placeholder', 'Enter amount in USD');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(onNext).toHaveBeenCalledWith(5000n, false));
  });

  it('rejects a USD amount that exceeds the BTC balance', async () => {
    const { onNext } = renderAmountStep();

    fireEvent.click(await screen.findByRole('button', { name: '₿' }));
    fireEvent.change(screen.getByTestId('amount-input'), { target: { value: '500' } });

    // $500 = 500,000 sats > 100,000 sats balance
    await screen.findByText('Amount exceeds available balance');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(onNext).not.toHaveBeenCalled();
  });

  it('offers no USD toggle while the rate has not loaded', async () => {
    const client = createMockClient({
      listFiatRates: vi.fn().mockResolvedValue({ rates: [] }),
    } as unknown as Partial<BreezSdk>);
    renderAmountStep({}, client);

    await waitFor(() => expect(client.listFiatRates).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '₿' })).toBeNull();
    expect(screen.getByTestId('amount-input')).toHaveAttribute(
      'placeholder',
      'Enter amount in sats'
    );
  });

  const buttonLabels = () => screen.getAllByRole('button').map((b) => b.textContent);

  // The mock rate matches the pre-rate fallback scale, so a test that asserts
  // against it cannot tell the two apart. Waiting for the switcher is what
  // proves the rate landed first.
  const ratedLabels = async () => {
    await screen.findByRole('button', { name: '₿' });
    return buttonLabels();
  };

  it('offers only quick amounts the balance covers', async () => {
    // 3,000 sats clears ₿1 000 and ₿2 000 and nothing above.
    renderAmountStep({ balanceSats: 3000 });

    const labels = await ratedLabels();
    expect(labels).toContain('₿1 000');
    expect(labels).toContain('₿2 000');
    expect(labels).not.toContain('₿5 000');
    expect(labels).not.toContain('₿100 000');
  });

  it('never offers the whole balance as a quick amount', async () => {
    // 100,000 sats: the largest round amount inside the fee headroom is
    // ₿50 000, so tapping a quick amount can't dead-end on insufficient funds.
    renderAmountStep();

    const labels = await ratedLabels();
    expect(labels).toEqual(expect.arrayContaining(['₿2 000', '₿10 000', '₿50 000']));
    expect(labels).not.toContain('₿100 000');
  });

  it('scales the quick amounts to the loaded rate, not the fallback', async () => {
    // A rate of 2,000 sats to the dollar puts the smallest round amount worth a
    // dollar at ₿2 000. The fallback scale would still offer ₿1 000.
    const client = createMockClient({
      listFiatRates: vi.fn().mockResolvedValue({ rates: [{ coin: 'USD', value: 50000 }] }),
    } as unknown as Partial<BreezSdk>);
    renderAmountStep({ balanceSats: 3000 }, client);

    await waitFor(() => expect(buttonLabels()).not.toContain('₿1 000'));
    expect(buttonLabels()).toContain('₿2 000');
  });

  it('offers sat quick amounts before any rate has loaded', () => {
    // Sats entry works without a rate, so the row falls back rather than
    // waiting. Asserted synchronously: the rate never arrives here.
    const client = createMockClient({
      listFiatRates: vi.fn(() => new Promise(() => {})),
    } as unknown as Partial<BreezSdk>);
    renderAmountStep({ balanceSats: 3000 }, client);

    expect(buttonLabels()).toEqual(expect.arrayContaining(['₿1 000', '₿2 000']));
  });

  it('offers the currency the balance header shows', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD', 'EUR'] });
    setDisplayFiatCurrency('EUR');
    try {
      const { onNext } = renderAmountStep();
      fireEvent.click(await screen.findByRole('button', { name: '₿' }));

      const input = screen.getByTestId('amount-input');
      expect(input).toHaveAttribute('placeholder', 'Enter amount in EUR');
      // €9.20 at 92,000 EUR per BTC is 10,000 sats.
      fireEvent.change(input, { target: { value: '9.20' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(onNext).toHaveBeenCalledWith(10000n, false));
    } finally {
      saveFiatSettings({ selectedCurrencies: ['USD'] });
      setDisplayFiatCurrency('USD');
    }
  });

  it('steps through every selected currency, each at its own rate, then back to sats', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD', 'EUR'] });
    setDisplayFiatCurrency('EUR');
    try {
      const { onNext } = renderAmountStep();
      const input = screen.getByTestId('amount-input');

      fireEvent.click(await screen.findByRole('button', { name: '₿' }));
      expect(input).toHaveAttribute('placeholder', 'Enter amount in EUR');
      fireEvent.click(screen.getByRole('button', { name: '€' }));
      expect(input).toHaveAttribute('placeholder', 'Enter amount in USD');

      // $10 at 100,000 USD per BTC is 10,000 sats.
      fireEvent.change(input, { target: { value: '10' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(onNext).toHaveBeenCalledWith(10000n, false));

      fireEvent.click(screen.getByRole('button', { name: '$' }));
      expect(input).toHaveAttribute('placeholder', 'Enter amount in sats');
    } finally {
      saveFiatSettings({ selectedCurrencies: ['USD'] });
      setDisplayFiatCurrency('USD');
    }
  });

  it('keeps cross-chain (amountFirst) USD-only with no toggle', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD', 'EUR'] });
    setDisplayFiatCurrency('EUR');
    try {
      renderAmountStep({ amountFirst: true });
      expect(screen.getByTestId('amount-input')).toHaveAttribute('placeholder', 'Enter amount in USD');
    } finally {
      saveFiatSettings({ selectedCurrencies: ['USD'] });
      setDisplayFiatCurrency('USD');
    }
  });

  it('keeps cross-chain (amountFirst) USD-only with no toggle, by default', async () => {
    renderAmountStep({ amountFirst: true });

    expect(screen.getByTestId('amount-input')).toHaveAttribute(
      'placeholder',
      'Enter amount in USD'
    );
    expect(screen.queryByRole('button', { name: '₿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '$' })).toBeNull();
  });
});

describe('AmountStep cross-chain with stable balance saved as USDB', () => {
  const USDB: TokenMetadata = {
    identifier: USDB_TOKEN_IDENTIFIER,
    issuerPublicKey: '',
    name: 'USDB',
    ticker: 'USDB',
    decimals: 6,
    maxSupply: 0n,
    isFreezable: false,
  };

  const stableClient = (getTokensMetadata: ReturnType<typeof vi.fn>) => createMockClient({
    getUserSettings: vi.fn().mockResolvedValue({ sparkPrivateModeEnabled: false, stableBalanceActiveLabel: USDB_TICKER }),
    getTokensMetadata,
  } as unknown as Partial<BreezSdk>);

  const sendFiveDollars = async () => {
    fireEvent.change(screen.getByTestId('amount-input'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  };

  it('sends dollars as sats when the token metadata fails to load', async () => {
    const getTokensMetadata = vi.fn().mockRejectedValue(new Error('network'));
    const { onNext } = renderAmountStep({ amountFirst: true }, stableClient(getTokensMetadata));
    // The request goes out only once the saved label has resolved to the token.
    await waitFor(() => expect(getTokensMetadata).toHaveBeenCalled());
    await act(async () => {});

    await sendFiveDollars();

    await waitFor(() => expect(onNext).toHaveBeenLastCalledWith(5000n, false));
  });

  it('sends dollars as the token once stable balance is on', async () => {
    const getTokensMetadata = vi.fn().mockResolvedValue({ tokensMetadata: [USDB] });
    const { onNext } = renderAmountStep(
      { amountFirst: true, tokenBalance: 10_000_000n },
      stableClient(getTokensMetadata),
    );
    await waitFor(() => expect(getTokensMetadata).toHaveBeenCalled());
    await act(async () => {});

    await sendFiveDollars();

    await waitFor(() => expect(onNext).toHaveBeenLastCalledWith(5_000_000n, false, USDB_TOKEN_IDENTIFIER));
  });
});
