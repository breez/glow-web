import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BreezSdk, GetInfoResponse } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { StableBalanceProvider } from '@/contexts/StableBalanceContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import { saveFiatSettings, getDisplayFiatCurrency } from '@/services/settings';
import CollapsingWalletHeader from './CollapsingWalletHeader';

afterEach(() => localStorage.clear());

describe('fiat equivalent on the balance header', () => {
  // The header stays mounted under Settings, so a currency added there has to
  // reach the tap without a restart.
  it('cycles to a currency added after it mounted', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD'] });
    const client = createMockClient() as unknown as BreezSdk;
    const { container } = render(
      <ToastProvider>
        <WalletProvider client={client} isConnected>
          <FiatDataProvider>
            <StableBalanceProvider>
              <CollapsingWalletHeader
                walletInfo={{ balanceSats: 100_000, tokenBalances: new Map() } as unknown as GetInfoResponse}
                scrollProgress={0}
                onOpenMenu={() => {}}
              />
            </StableBalanceProvider>
          </FiatDataProvider>
        </WalletProvider>
      </ToastProvider>,
    );
    await waitFor(() => expect(container.textContent).toContain('$'));
    expect(container.querySelector('div.cursor-pointer.mt-2')).toBeNull();

    act(() => saveFiatSettings({ selectedCurrencies: ['USD', 'EUR'] }));

    const tap = await waitFor(() => {
      const el = container.querySelector('div.cursor-pointer.mt-2');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await userEvent.click(tap);
    expect(getDisplayFiatCurrency()).toBe('EUR');
    expect(screen.getByTestId('wallet-balance')).toBeInTheDocument();
  });
});
