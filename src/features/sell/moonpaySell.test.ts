import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CrossChainRoutePair } from '@breeztech/breez-sdk-spark';
import {
  depositAmount,
  isSaleStarted,
  markDepositSent,
  markSaleStarted,
  parseSellRedirect,
  prepareSellDeposit,
  sellRedirectUrl,
  wasDepositSent,
} from './moonpaySell';

const ADDRESS = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const redirect = (params: Record<string, string>, path = '/sell') =>
  `https://glow-app.co${path}?${new URLSearchParams(params)}`;
const COMPLETE = {
  transactionId: 'a1b2c3',
  baseCurrencyCode: 'usdc_sol',
  baseCurrencyAmount: '50.00',
  depositWalletAddress: ADDRESS,
};

describe('parseSellRedirect', () => {
  it('reads the deposit MoonPay asks for', () => {
    expect(parseSellRedirect(redirect(COMPLETE))).toEqual({ transactionId: 'a1b2c3', amount: '50.00', address: ADDRESS });
  });

  it('refuses anything but a complete USDC-on-Solana redirect', () => {
    const without = (key: string) => Object.fromEntries(Object.entries(COMPLETE).filter(([k]) => k !== key));
    for (const url of [
      redirect(COMPLETE, '/'),
      redirect(COMPLETE, '/sell/x'),
      redirect(without('transactionId')),
      redirect(without('depositWalletAddress')),
      redirect(without('baseCurrencyAmount')),
      redirect(without('baseCurrencyCode')),
      redirect({ ...COMPLETE, baseCurrencyCode: 'usdc' }),
      redirect({ ...COMPLETE, baseCurrencyAmount: '0.00' }),
      redirect({ ...COMPLETE, baseCurrencyAmount: '-5' }),
      redirect({ ...COMPLETE, baseCurrencyAmount: '1e3' }),
      // Cut to 6 decimals it would be short.
      redirect({ ...COMPLETE, baseCurrencyAmount: '50.0000001' }),
      'not a url',
    ]) {
      expect(parseSellRedirect(url)).toBeNull();
    }
  });
});

describe('depositAmount', () => {
  it('sends the USD token at par in its own decimals', () => {
    expect(depositAmount('50.25', { type: 'token', tokenIdentifier: 'usdb', decimals: 6 }))
      .toEqual({ amount: 50_250_000n, tokenIdentifier: 'usdb' });
  });

  it('sizes sats so the SDK converts them back to at least the USDC asked for', () => {
    for (const btcUsdRate of [60_000, 97_123.45, 100_000, 123_456.789]) {
      for (const usdc of ['0.01', '19.52', '50.00', '1234.56', '10000.00']) {
        const micros = Math.round(Number(usdc) * 1e6);
        const { amount, tokenIdentifier } = depositAmount(usdc, { type: 'sats', btcUsdRate });
        // `convert_sats_to_destination_amount` in the SDK.
        const usdcFor = (sats: number) => Math.floor((sats * btcUsdRate * 1e6) / 1e8);
        expect(tokenIdentifier).toBeUndefined();
        expect(usdcFor(Number(amount))).toBeGreaterThanOrEqual(micros);
        expect(usdcFor(Number(amount) - 1)).toBeLessThan(micros);
      }
    }
  });
});

const route = (asset: string, chain: string): CrossChainRoutePair => ({
  provider: 'orchestra',
  chain,
  asset,
  decimals: 6,
  exactOutEligible: false,
  acceptedAssets: [],
  deliveryMethods: ['spark'],
});

function fakeSdk(estimatedOut: bigint) {
  return {
    parse: vi.fn().mockResolvedValue({ type: 'crossChainAddress', address: ADDRESS, addressFamily: 'solana' }),
    getCrossChainRoutes: vi.fn().mockResolvedValue([route('USDT', 'solana'), route('USDC', 'base'), route('USDC', 'solana')]),
    prepareSendPayment: vi.fn().mockResolvedValue({ paymentMethod: { type: 'crossChainAddress', estimatedOut } }),
  };
}

describe('prepareSellDeposit', () => {
  const deposit = { transactionId: 'a1b2c3', amount: '50.00', address: ADDRESS };
  const usdb = { type: 'token', tokenIdentifier: 'usdb', decimals: 6 } as const;

  it('prepares the USDC-on-Solana route for the asked amount, fees excluded', async () => {
    const sdk = fakeSdk(50_075_000n);
    await prepareSellDeposit(sdk as never, deposit, usdb);
    expect(sdk.prepareSendPayment).toHaveBeenCalledWith({
      paymentRequest: { type: 'crossChain', address: ADDRESS, route: route('USDC', 'solana') },
      amount: 50_000_000n,
      tokenIdentifier: 'usdb',
    });
  });

  it('refuses a quote that leaves MoonPay short', async () => {
    await expect(prepareSellDeposit(fakeSdk(49_999_999n) as never, deposit, usdb)).rejects.toThrow('less than MoonPay asked for');
  });
});

describe('sale guards', () => {
  beforeEach(() => localStorage.clear());

  it('accepts a redirect only within 48 hours of opening MoonPay', () => {
    expect(isSaleStarted()).toBe(false);
    markSaleStarted(1_000);
    expect(isSaleStarted(1_000 + 47 * 3_600_000)).toBe(true);
    expect(isSaleStarted(1_000 + 48 * 3_600_000)).toBe(false);
  });

  it('remembers each sent deposit', () => {
    markDepositSent('a1b2c3');
    expect(wasDepositSent('a1b2c3')).toBe(true);
    expect(wasDepositSent('d4e5f6')).toBe(false);
  });
});

describe('sellRedirectUrl', () => {
  it('comes back through the production site when this origin is not https', () => {
    expect(window.location.protocol).not.toBe('https:');
    expect(sellRedirectUrl()).toBe('https://glow-app.co/sell');
  });
});
