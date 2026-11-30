import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { WalletProvider } from '@/contexts/WalletContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { FiatDataProvider } from '@/contexts/FiatDataContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import { setDevMode, saveFiatSettings, setDisplayFiatCurrency } from '@/services/settings';
import SettingsPage from './SettingsPage';

const renderSettings = () => render(
  <ToastProvider>
  <WalletProvider client={createMockClient() as unknown as BreezSdk} isConnected>
  <FiatDataProvider>
  <SettingsPage
    onBack={vi.fn()}
    config={null}
    onOpenFiatCurrencies={vi.fn()}
    onOpenLanguage={vi.fn()}
    onOpenBuyProviders={vi.fn()}
    onOpenPasskeySettings={vi.fn()}
    onOpenSecurity={vi.fn()}
    onOpenBackup={vi.fn()}
    onOpenUnilateralExit={vi.fn()}
  />
  </FiatDataProvider>
  </WalletProvider>
  </ToastProvider>
);

// `vite.config.ts` defines this at build time, so the version line has nothing
// to read under vitest.
vi.stubGlobal('__APP_VERSION__', '0.0.0-test');

afterEach(() => {
  setDevMode(false);
  localStorage.clear();
});

describe('unilateral exit on the settings page', () => {
  it('is offered without dev mode', () => {
    setDevMode(false);
    renderSettings();

    expect(screen.getByTestId('settings-unilateral-exit')).toBeInTheDocument();
  });
});

describe('the Fiat Currencies row symbol', () => {
  const symbolFor = (id: string) => {
    saveFiatSettings({ selectedCurrencies: [id] });
    setDisplayFiatCurrency(id);
    const { unmount } = renderSettings();
    return { unmount };
  };

  it('shows the glyph of the active currency', () => {
    const { unmount } = symbolFor('EUR');
    expect(screen.getByText('€').className).toContain('text-lg');
    unmount();
  });

  it('writes the dirham and riyal with their signs, not the bare code', () => {
    const { unmount } = symbolFor('AED');
    expect(screen.getByText('\u20C3').className).toContain('text-lg');
    expect(screen.queryByText('AED')).toBeNull();
    unmount();

    symbolFor('SAR');
    expect(screen.getByText('\u20C1').className).toContain('text-lg');
  });

  it('keeps the code for a currency that officially goes by it', () => {
    symbolFor('CHF');
    expect(screen.getByText('CHF').className).toContain('text-[10px]');
  });
});
