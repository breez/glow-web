import { describe, it, expect, vi } from 'vitest';
import type { LightningAddressInfo } from '@breeztech/breez-sdk-spark';
import { getMtPelerinUrl, mtPelerinUnits, parseMtPelerinAmount } from './mtPelerin';

describe('mtPelerinUnits', () => {
  const fiat = (currency: string) => ({ type: 'fiat', currency });
  const sats = { type: 'sats' };

  it('starts in the currency the balance shows, then the other currencies, then sats', () => {
    expect(mtPelerinUnits(['USD', 'EUR', 'CHF'], 'EUR')).toEqual([fiat('EUR'), fiat('CHF'), fiat('USD'), sats]);
  });

  it('leaves out the currencies Mt Pelerin does not take', () => {
    expect(mtPelerinUnits(['BRL', 'EUR', 'eur'], 'BRL')).toEqual([fiat('EUR'), sats]);
  });

  it('offers USD when Mt Pelerin takes none of the currencies', () => {
    expect(mtPelerinUnits(['BRL'], 'BRL')).toEqual([fiat('USD'), sats]);
  });
});

describe('parseMtPelerinAmount', () => {
  it('reads whole units of the currency', () => {
    expect(parseMtPelerinAmount('100')).toBe(100);
  });

  it('rejects empty, zero, fractional and malformed input', () => {
    for (const input of ['', '0', '12.5', 'abc', '1e5', '-5', '99999999999999999']) {
      expect(parseMtPelerinAmount(input)).toBeNull();
    }
  });
});

describe('getMtPelerinUrl', () => {
  const ADDRESS = { lightningAddress: 'satoshi@breez.tips' } as LightningAddressInfo;
  const mockSdk = (address?: LightningAddressInfo) => ({
    buyBitcoin: vi.fn().mockResolvedValue({ url: 'mtp-url' }),
    getLightningAddress: vi.fn().mockResolvedValue(address),
    checkLightningAddressAvailable: vi.fn().mockResolvedValue(true),
    registerLightningAddress: vi.fn().mockResolvedValue(ADDRESS),
  });

  it('asks the SDK for a purchase of the fiat amount', async () => {
    const sdk = mockSdk(ADDRESS);

    await expect(getMtPelerinUrl(sdk, 100, { type: 'fiat', currency: 'EUR' })).resolves.toBe('mtp-url');
    expect(sdk.buyBitcoin).toHaveBeenCalledWith({
      type: 'mtPelerin',
      amount: { type: 'source', amount: 100, currency: 'EUR' },
    });
  });

  it('asks the SDK for a purchase of the sats amount', async () => {
    const sdk = mockSdk(ADDRESS);

    await expect(getMtPelerinUrl(sdk, 50_000, { type: 'sats' })).resolves.toBe('mtp-url');
    expect(sdk.buyBitcoin).toHaveBeenCalledWith({
      type: 'mtPelerin',
      amount: { type: 'destination', amountSats: 50_000 },
    });
  });

  it('registers a Lightning address before the purchase when the wallet has none', async () => {
    const sdk = mockSdk();
    sdk.getLightningAddress.mockResolvedValueOnce(undefined).mockResolvedValue(ADDRESS);

    await expect(getMtPelerinUrl(sdk, 100, { type: 'fiat', currency: 'EUR' })).resolves.toBe('mtp-url');
    expect(sdk.registerLightningAddress).toHaveBeenCalledTimes(1);
    expect(sdk.registerLightningAddress.mock.invocationCallOrder[0]).toBeLessThan(sdk.buyBitcoin.mock.invocationCallOrder[0]);
  });

  it('does not register again when the wallet has an address', async () => {
    const sdk = mockSdk(ADDRESS);

    await getMtPelerinUrl(sdk, 100, { type: 'fiat', currency: 'EUR' });
    expect(sdk.registerLightningAddress).not.toHaveBeenCalled();
  });
});
