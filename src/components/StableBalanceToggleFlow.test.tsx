import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { ConversionEstimate, TokenMetadata } from '@breeztech/breez-sdk-spark';
import StableBalanceToggleFlow from './StableBalanceToggleFlow';
import { USDB_TOKEN_IDENTIFIER } from '../constants/stableBalance';

const toggleStableBalance = vi.fn();

const wallet = vi.hoisted(() => ({
  getInfo: vi.fn(),
  getTokensMetadata: vi.fn(),
  fetchConversionLimits: vi.fn(),
  receivePayment: vi.fn(),
  prepareSendPayment: vi.fn(),
}));

const fiat = vi.hoisted(() => ({
  refreshFiatData: vi.fn(),
}));

vi.mock('../contexts/WalletContext', () => ({
  useWallet: () => wallet,
  useSdkEvents: () => () => () => {},
}));
vi.mock('../contexts/StableBalanceContext', () => ({
  useStableBalance: () => ({ toggleStableBalance, displayConfig: null }),
}));
vi.mock('../contexts/FiatDataContext', () => ({
  useFiatData: () => fiat,
}));
// Partial: the logger reads its own settings through this module, and a bare
// mock takes those with it.
vi.mock('../services/settings', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/settings')>()),
  hasAcceptedStableDisclaimer: () => true,
  setStableDisclaimerAccepted: () => {},
}));

const USDB: TokenMetadata = {
  identifier: USDB_TOKEN_IDENTIFIER,
  issuerPublicKey: '',
  name: 'USDB',
  ticker: 'USDB',
  decimals: 6,
  maxSupply: 0n,
  isFreezable: false,
};

const holding = (balanceSats: number, usdb = 0n) => ({
  balanceSats,
  tokenBalances: new Map(usdb > 0n ? [[USDB_TOKEN_IDENTIFIER, { balance: usdb, tokenMetadata: USDB }]] : []),
});

const quote = (amountIn: bigint, fee: bigint): { conversionEstimate: ConversionEstimate } => ({
  conversionEstimate: {
    options: { conversionType: { type: 'fromBitcoin' } },
    amountIn,
    amountOut: 0n,
    fee,
  },
});

const TOO_LOW = 'Balance too low to convert: it will remain as change';
const FEE_UNKNOWN = "Could not estimate fee";
const NO_RATES = { fiatRates: [], fiatCurrencies: [] };

beforeEach(() => {
  cleanup();
  toggleStableBalance.mockReset();
  // At USD 45 000 per BTC the mainnet minimum, about USD 0.82, is 1 830 sats.
  fiat.refreshFiatData.mockReset().mockResolvedValue({ fiatRates: [{ coin: 'USD', value: 45_000 }], fiatCurrencies: [] });
  wallet.getInfo.mockReset().mockResolvedValue(holding(0));
  wallet.getTokensMetadata.mockReset().mockResolvedValue({ tokensMetadata: [USDB] });
  wallet.fetchConversionLimits.mockReset().mockImplementation(async ({ conversionType }) =>
    conversionType.type === 'fromBitcoin'
      ? { minFromAmount: 1_830n, minToAmount: 816_000n }
      : { minFromAmount: 816_000n, minToAmount: 1_830n });
  wallet.receivePayment.mockReset().mockResolvedValue({ paymentRequest: 'sp1self' });
  wallet.prepareSendPayment.mockReset();
});

const renderFlow = (direction: 'toToken' | 'toBitcoin' = 'toToken') => {
  const onComplete = vi.fn();
  render(
    <StableBalanceToggleFlow isOpen direction={direction} onComplete={onComplete} onCancel={() => {}} />,
  );
  return { onComplete };
};

describe('switching to USD', () => {
  it('opens on the fee sheet, not the accepted disclaimer, while the quote loads', () => {
    wallet.getInfo.mockReturnValue(new Promise(() => {}));
    renderFlow();

    expect(screen.getByText('Convert to USD')).toBeInTheDocument();
    expect(screen.queryByText('Stable Balance')).not.toBeInTheDocument();
  });

  it('holds the sheet open and names the failure when the switch fails', async () => {
    toggleStableBalance.mockRejectedValue(new Error('user settings unavailable'));
    const { onComplete } = renderFlow();

    fireEvent.click(await screen.findByText('Confirm'));

    expect(await screen.findByText('Could not switch to USD. Please try again.')).toBeInTheDocument();
    // The whole point: a failed switch must not report itself as done.
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('completes when the switch goes through', async () => {
    toggleStableBalance.mockResolvedValue(undefined);
    const { onComplete } = renderFlow();

    fireEvent.click(await screen.findByText('Confirm'));

    await waitFor(() => expect(onComplete).toHaveBeenCalled());
  });

  it('says the balance is too low before quoting sats under the minimum', async () => {
    wallet.getInfo.mockResolvedValue(holding(1_500));
    renderFlow();

    expect(await screen.findByText(TOO_LOW)).toBeInTheDocument();
    expect(wallet.prepareSendPayment).not.toHaveBeenCalled();
  });

  it('quotes a balance just over the minimum at the minimum, and shows the fee in sats', async () => {
    // 90% of 1 900 sats is under the minimum out, which the SDK would refuse.
    wallet.getInfo.mockResolvedValue(holding(1_900));
    wallet.prepareSendPayment.mockResolvedValue(quote(1_880n, 20n));
    renderFlow();

    const fee = await screen.findByText('Conversion fee:');
    expect(fee.textContent).toContain('₿20');
    expect(wallet.prepareSendPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 816_000n }));
    expect(screen.queryByText(TOO_LOW)).not.toBeInTheDocument();
  });

  it('says the balance is too low when the quote needs more sats than there are', async () => {
    wallet.getInfo.mockResolvedValue(holding(1_850));
    wallet.prepareSendPayment.mockResolvedValue(quote(1_860n, 20n));
    renderFlow();

    expect(await screen.findByText(TOO_LOW)).toBeInTheDocument();
  });

  it('reads the below-minimum error when the limits are unavailable', async () => {
    wallet.getInfo.mockResolvedValue(holding(1_500));
    wallet.fetchConversionLimits.mockRejectedValue(new Error('network'));
    wallet.prepareSendPayment.mockRejectedValue(
      new Error('Conversion amount is below the minimum: Amount too small'),
    );
    renderFlow();

    expect(await screen.findByText(TOO_LOW)).toBeInTheDocument();
  });

  it('says the fee is unknown, not the balance too low, when no rate has loaded', async () => {
    fiat.refreshFiatData.mockResolvedValue(NO_RATES);
    wallet.getInfo.mockResolvedValue(holding(1_000_000));
    wallet.prepareSendPayment.mockResolvedValue(quote(1_850n, 7n));
    renderFlow();

    expect(await screen.findByText(FEE_UNKNOWN)).toBeInTheDocument();
    expect(screen.queryByText(TOO_LOW)).not.toBeInTheDocument();
    expect(wallet.prepareSendPayment).not.toHaveBeenCalled();
  });
});

describe('switching back to BTC', () => {
  it('says the balance is too low when prepare refuses USD under the minimum', async () => {
    wallet.getInfo.mockResolvedValue(holding(0, 460_000n));
    wallet.prepareSendPayment.mockRejectedValue(
      new Error('Conversion amount is below the minimum: balance 460000 is under 816000'),
    );
    renderFlow('toBitcoin');

    expect(await screen.findByText(TOO_LOW)).toBeInTheDocument();
  });

  it('says the fee is unknown, not the balance too low, when no rate has loaded', async () => {
    fiat.refreshFiatData.mockResolvedValue(NO_RATES);
    wallet.getInfo.mockResolvedValue(holding(0, 5_000_000n));
    renderFlow('toBitcoin');

    expect(await screen.findByText(FEE_UNKNOWN)).toBeInTheDocument();
    expect(screen.queryByText(TOO_LOW)).not.toBeInTheDocument();
    expect(wallet.prepareSendPayment).not.toHaveBeenCalled();
  });
});
