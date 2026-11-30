import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import { getFiatSettings, saveFiatSettings } from '@/services/settings';
import FiatCurrenciesPage from './FiatCurrenciesPage';

afterEach(() => localStorage.clear());

// Rows are stacked 100px apart, so a pointer height picks a row.
const stackRows = () => {
  ['USD', 'EUR', 'TRY'].forEach((id, i) => {
    const row = screen.getByTestId(`fiat-drag-${id}`).closest('div[class*="rounded-xl"]') as HTMLElement;
    row.getBoundingClientRect = () => ({ top: i * 100, bottom: i * 100 + 90, left: 0, right: 300, width: 300, height: 90, x: 0, y: i * 100, toJSON: () => ({}) });
  });
};

describe('reordering selected currencies', () => {
  it('drags a row by its handle with pointer events, which a touch screen sends', async () => {
    saveFiatSettings({ selectedCurrencies: ['USD', 'EUR', 'TRY'] });
    const client = createMockClient({
      listFiatCurrencies: vi.fn().mockResolvedValue({
        currencies: ['USD', 'EUR', 'TRY'].map((id) => ({ id, info: { name: id, fractionSize: 2, symbol: { grapheme: id } } })),
      }),
    } as never) as unknown as BreezSdk;
    render(
      <WalletProvider client={client} isConnected>
        <FiatCurrenciesPage onBack={() => {}} />
      </WalletProvider>,
    );
    await screen.findByTestId('fiat-drag-USD');
    stackRows();

    const handle = screen.getByTestId('fiat-drag-USD');
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 250 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 250 });

    expect(getFiatSettings().selectedCurrencies).toEqual(['EUR', 'TRY', 'USD']);
  });
});
