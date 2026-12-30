import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrossChainRoutePair } from '@breeztech/breez-sdk-spark';
import {
  checkSale,
  depositAmount,
  depositState,
  forgetDeposit,
  keepDeposit,
  keepDepositIfNone,
  markDeposit,
  markSaleStarted,
  parseSellRedirect,
  prepareSellDeposit,
  sellableUsd,
  sellAmountError,
  sellRedirectUrl,
  unfinishedDeposit,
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

const HOUR = 3_600_000;
const DEPOSIT = { transactionId: 'a1b2c3', amount: '50.00', address: ADDRESS };
const link = (externalId: string) => `https://sell.moonpay.com/?externalTransactionId=${encodeURIComponent(externalId)}`;

describe('checkSale', () => {
  const moonpaySays = (sale: object | null, status = 200) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: status === 200, status, json: async () => sale });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const OPEN = { externalTransactionId: 'serial,pub,1', baseCurrencyAmount: 50, status: 'waitingForDeposit' };

  beforeEach(() => {
    localStorage.clear();
    markSaleStarted(link('serial,pub,1'), 0);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('accepts a sale that carries the id of a link Glow opened', async () => {
    markSaleStarted(link('serial,pub,2'), 0);
    moonpaySays(OPEN);
    expect(await checkSale(DEPOSIT, HOUR)).toBe('waiting');
  });

  it("refuses someone else's sale, another amount, a closed sale and one MoonPay doesn't know", async () => {
    for (const sale of [
      { ...OPEN, externalTransactionId: 'other,pub,1' },
      { ...OPEN, externalTransactionId: null },
      { ...OPEN, baseCurrencyAmount: 49 },
      { ...OPEN, status: 'failed' },
    ]) {
      moonpaySays(sale);
      expect(await checkSale(DEPOSIT, HOUR)).toBe('unknown');
    }
    moonpaySays(null, 404);
    expect(await checkSale(DEPOSIT, HOUR)).toBe('unknown');
  });

  it('says a sale MoonPay already has the USDC for is paid', async () => {
    moonpaySays({ ...OPEN, status: 'pending' });
    expect(await checkSale(DEPOSIT, HOUR)).toBe('paid');
  });

  it('refuses without asking MoonPay once 48 hours have passed', async () => {
    const fetchMock = moonpaySays(OPEN);
    expect(await checkSale(DEPOSIT, 48 * HOUR)).toBe('unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws when MoonPay cannot say, so nothing is sent on a guess', async () => {
    moonpaySays(null, 500);
    await expect(checkSale(DEPOSIT, HOUR)).rejects.toThrow('500');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(checkSale(DEPOSIT, HOUR)).rejects.toMatchObject({ kind: 'networkError' });
  });
});

describe('the unfinished deposit', () => {
  beforeEach(() => localStorage.clear());

  it('is kept until it is paid, forgotten or 48 hours old', () => {
    keepDeposit(DEPOSIT, 0);
    expect(unfinishedDeposit(47 * HOUR)).toEqual(DEPOSIT);
    expect(unfinishedDeposit(48 * HOUR)).toBeNull();
    markDeposit('a1b2c3', 'tried');
    expect(unfinishedDeposit(HOUR)).toBeNull();
    expect(depositState('a1b2c3')).toBe('tried');
    expect(depositState('d4e5f6')).toBeNull();
  });

  it('is not replaced by a return MoonPay has not confirmed', () => {
    const other = { ...DEPOSIT, transactionId: 'd4e5f6' };
    keepDeposit(DEPOSIT, 0);
    keepDepositIfNone(other, HOUR);
    forgetDeposit('d4e5f6');
    expect(unfinishedDeposit(HOUR)).toEqual(DEPOSIT);
    keepDeposit(other, HOUR);
    expect(unfinishedDeposit(HOUR)).toEqual(other);
    forgetDeposit('d4e5f6');
    expect(unfinishedDeposit(HOUR)).toBeNull();
  });
});

describe('the balance check', () => {
  const info = { balanceSats: 50_000, tokenBalances: new Map([['usdb', { balance: 30_000_000n }]]) } as never;

  it('counts what the deposit would spend: the stable token, or sats at the BTC price', () => {
    expect(sellableUsd(info, 'usdb', 100_000)).toBe(30_000_000n);
    expect(sellableUsd(info, null, 100_000)).toBe(50_000_000n);
    expect(sellableUsd(info, null, undefined)).toBeNull();
    expect(sellableUsd(null, 'usdb', 100_000)).toBeNull();
  });

  it("puts MoonPay's limits before the balance", () => {
    const limits = { min: 20_000_000n, max: 100_000_000n };
    expect(sellAmountError(30_000_000n, limits, 30_000_000n)).toBeNull();
    expect(sellAmountError(40_000_000n, limits, 30_000_000n)).toBe('Amount exceeds available balance');
    expect(sellAmountError(40_000_000n, null, 30_000_000n)).toBe('Amount exceeds available balance');
    expect(sellAmountError(10_000_000n, limits, 5_000_000n)).toBe('Amount must be at least $20.00');
    expect(sellAmountError(40_000_000n, limits, null)).toBeNull();
  });
});

describe('sellRedirectUrl', () => {
  it('comes back through the production site when this origin is not https', () => {
    expect(window.location.protocol).not.toBe('https:');
    expect(sellRedirectUrl()).toBe('https://glow-app.co/sell');
  });
});
