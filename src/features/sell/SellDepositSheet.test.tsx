import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WalletProvider } from '@/contexts/WalletContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import SellDepositSheet from './SellDepositSheet';
import { depositState, markSaleStarted, unfinishedDeposit } from './moonpaySell';

const USDB = 'btkn1usdb';
const ADDRESS = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const ROUTE = { provider: 'orchestra', chain: 'solana', asset: 'USDC', decimals: 6 };

const stable = vi.hoisted(() => ({ value: {} as object }));
vi.mock('@/contexts/StableBalanceContext', () => ({ useStableBalance: () => stable.value }));

const STABLE_ON = { tokenIdentifier: USDB, displayConfig: { symbol: '$', symbolPosition: 'before', decimals: 6, fractionSize: 2 } };
const STABLE_OFF = { tokenIdentifier: null, displayConfig: null };

const DEPOSIT = { transactionId: 'a1b2c3', amount: '50.00', address: ADDRESS };
const quote = (amountIn: bigint, tokenIdentifier?: string) => ({
  tokenIdentifier,
  paymentMethod: {
    type: 'crossChainAddress',
    route: ROUTE,
    recipientAddress: ADDRESS,
    amountIn,
    estimatedOut: 50_000_000n,
    feeAmount: 250_000n,
    expiresAt: '2099-01-01T00:00:00Z',
  },
});
const sdkError = (kind: string) => Object.assign(new Error('raw SDK text'), { kind });

function renderSheet(overrides: object = {}, deposit: typeof DEPOSIT | null = DEPOSIT) {
  const client = createMockClient({
    parse: vi.fn().mockResolvedValue({ type: 'crossChainAddress', address: ADDRESS, addressFamily: 'solana' }),
    getCrossChainRoutes: vi.fn().mockResolvedValue([ROUTE]),
    prepareSendPayment: vi.fn().mockResolvedValue(quote(50_250_000n, USDB)),
    ...overrides,
  } as never);
  render(
    <WalletProvider client={client} isConnected>
      <SellDepositSheet deposit={deposit} onClose={vi.fn()} onStartNew={vi.fn()} />
    </WalletProvider>,
  );
  return client;
}

const moonpaySays = (sale: object) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => sale }));
const OPEN_SALE = { externalTransactionId: 'ours', baseCurrencyAmount: 50, status: 'waitingForDeposit' };

beforeEach(() => {
  localStorage.clear();
  stable.value = STABLE_ON;
  markSaleStarted('https://sell.moonpay.com/?externalTransactionId=ours');
  moonpaySays(OPEN_SALE);
});
afterEach(() => vi.unstubAllGlobals());

async function sendingAmount(amountIn: bigint, tokenIdentifier?: string) {
  renderSheet({ prepareSendPayment: vi.fn().mockResolvedValue(quote(amountIn, tokenIdentifier)) });
  return (await screen.findByText("You're sending")).nextElementSibling;
}

describe('the amount a deposit sends', () => {
  it('is in dollars when the route takes the stable token', async () => {
    stable.value = STABLE_ON;
    expect(await sendingAmount(50_250_000n, USDB)).toHaveTextContent('$50.25');
  });

  it('is in dollars when the stable token is converted to sats on the way', async () => {
    stable.value = STABLE_ON;
    expect(await sendingAmount(50_250_000n)).toHaveTextContent('$50.25');
  });

  it('is in sats without a stable balance', async () => {
    stable.value = STABLE_OFF;
    expect(await sendingAmount(50_250n)).toHaveTextContent('₿50 250');
  });
});

describe('a return that is not an open sale of ours', () => {
  it('never gets a quote or a send button', async () => {
    moonpaySays({ ...OPEN_SALE, externalTransactionId: 'theirs' });
    const client = renderSheet();
    expect(await screen.findByText(/Could not match this to an open sale/)).toBeInTheDocument();
    expect(client.prepareSendPayment).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sell-deposit-send')).toBeNull();
  });

  it('says so when it names no deposit', () => {
    renderSheet({}, null);
    expect(screen.getByText(/Could not match this to an open sale/)).toBeInTheDocument();
  });
});

describe('a deposit that goes wrong', () => {
  it.each([
    ['insufficientFunds', /needs 50\.00 USDC plus fees/],
    ['networkError', /check your connection/],
    ['crossChainRouteUnavailable', /Could not send USDC to MoonPay/],
    ['crossChainAmountOutOfRange', /Try a different amount/],
    ['sparkError', /^Nothing was sent. Please try again.$/],
  ])('explains %s while preparing, never in the words of the SDK', async (kind, text) => {
    renderSheet({ prepareSendPayment: vi.fn().mockRejectedValue(sdkError(kind)) });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/raw SDK text/)).toBeNull();
    // Another try with the same amount can't help an amount out of range.
    expect(screen.queryByText('Try Again') !== null).toBe(kind !== 'crossChainAmountOutOfRange');
    expect(screen.getByText('Start a New Sale')).toBeInTheDocument();
    expect(unfinishedDeposit()).toEqual(DEPOSIT);
  });

  it('is not offered again when the send may have left', async () => {
    renderSheet({ sendPayment: vi.fn().mockRejectedValue(sdkError('networkError')) });
    await userEvent.click(await screen.findByTestId('sell-deposit-send'));
    expect(await screen.findByTestId('payment-unconfirmed')).toHaveTextContent('may not have reached MoonPay');
    expect(depositState('a1b2c3')).toBe('tried');
    expect(unfinishedDeposit()).toBeNull();
  });

  it('can be sent again when the balance was too low to send it', async () => {
    renderSheet({ sendPayment: vi.fn().mockRejectedValue(sdkError('insufficientFunds')) });
    await userEvent.click(await screen.findByTestId('sell-deposit-send'));
    expect(await screen.findByText(/needs 50\.00 USDC plus fees/)).toBeInTheDocument();
    expect(unfinishedDeposit()).toEqual(DEPOSIT);
  });
});
