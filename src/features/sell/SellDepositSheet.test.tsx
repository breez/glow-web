import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WalletProvider } from '@/contexts/WalletContext';
import { createMockClient } from '@/test/mocks/mockWalletApi';
import SellDepositSheet from './SellDepositSheet';

const USDB = 'btkn1usdb';
const ADDRESS = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const ROUTE = { provider: 'orchestra', chain: 'solana', asset: 'USDC', decimals: 6 };

const stable = vi.hoisted(() => ({ value: {} as object }));
vi.mock('@/contexts/StableBalanceContext', () => ({ useStableBalance: () => stable.value }));

const STABLE_ON = { tokenIdentifier: USDB, displayConfig: { symbol: '$', symbolPosition: 'before', decimals: 6, fractionSize: 2 } };
const STABLE_OFF = { tokenIdentifier: null, displayConfig: null };

async function sendingAmount(amountIn: bigint, tokenIdentifier?: string) {
  const client = createMockClient({
    parse: vi.fn().mockResolvedValue({ type: 'crossChainAddress', address: ADDRESS, addressFamily: 'solana' }),
    getCrossChainRoutes: vi.fn().mockResolvedValue([ROUTE]),
    prepareSendPayment: vi.fn().mockResolvedValue({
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
    }),
  } as never);
  render(
    <WalletProvider client={client} isConnected>
      <SellDepositSheet deposit={{ transactionId: 'a1b2c3', amount: '50.00', address: ADDRESS }} onClose={vi.fn()} />
    </WalletProvider>,
  );
  return (await screen.findByText("You're sending")).nextElementSibling;
}

describe('the amount a deposit sends', () => {
  beforeEach(() => localStorage.clear());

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
