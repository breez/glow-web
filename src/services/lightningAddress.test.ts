import { describe, it, expect, vi } from 'vitest';
import type { LightningAddressInfo } from '@breeztech/breez-sdk-spark';
import { ensureLightningAddress } from './lightningAddress';

const ADDRESS = { lightningAddress: 'satoshi@breez.tips' } as LightningAddressInfo;

function mockSdk() {
  return {
    getLightningAddress: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(ADDRESS),
    checkLightningAddressAvailable: vi.fn().mockResolvedValue(true),
    registerLightningAddress: vi.fn().mockResolvedValue(ADDRESS),
  };
}

describe('ensureLightningAddress', () => {
  it('registers one address when two callers ask at once', async () => {
    const sdk = mockSdk();

    const [first, second] = await Promise.all([ensureLightningAddress(sdk), ensureLightningAddress(sdk)]);

    expect(first).toBe(ADDRESS);
    expect(second).toBe(ADDRESS);
    expect(sdk.registerLightningAddress).toHaveBeenCalledTimes(1);
  });

  it('tries a suffixed name when the first is taken', async () => {
    const sdk = mockSdk();
    sdk.checkLightningAddressAvailable.mockResolvedValueOnce(false);

    await expect(ensureLightningAddress(sdk)).resolves.toBe(ADDRESS);
    const [first, second] = sdk.checkLightningAddressAvailable.mock.calls.map(([req]) => req.username);
    expect(second).toMatch(new RegExp(`^${first}\\d{4}$`));
  });

  it('returns undefined when three names in a row are taken', async () => {
    const sdk = mockSdk();
    sdk.checkLightningAddressAvailable.mockResolvedValue(false);

    await expect(ensureLightningAddress(sdk)).resolves.toBeUndefined();
    expect(sdk.registerLightningAddress).not.toHaveBeenCalled();
  });

  it('lets a later call try again after a failure', async () => {
    const sdk = mockSdk();
    sdk.registerLightningAddress.mockRejectedValueOnce(new Error('offline'));

    await expect(ensureLightningAddress(sdk)).rejects.toThrow('offline');
    await expect(ensureLightningAddress(sdk)).resolves.toBe(ADDRESS);
  });
});
