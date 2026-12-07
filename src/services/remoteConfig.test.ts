import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { filterProvidersByPlatform, ALL_BUY_PROVIDERS } from './settings';
import { loadRemoteConfig } from './remoteConfig';

const serve = (body: unknown, ok = true) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok, json: async () => body }));

describe('hosted buy provider config', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    serve({ disabledBuyProviders: [] });
    await loadRemoteConfig();
  });

  it('drops a provider the config turns off, on every platform', async () => {
    serve({ disabledBuyProviders: ['cashApp'] });
    await loadRemoteConfig();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    expect(filterProvidersByPlatform(ALL_BUY_PROVIDERS, true)).toEqual(['moonpay']);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios');
    expect(filterProvidersByPlatform(ALL_BUY_PROVIDERS, true)).toEqual([]);
  });

  it('keeps the last list when the config cannot be read', async () => {
    serve({ disabledBuyProviders: ['moonpay'] });
    await loadRemoteConfig();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await loadRemoteConfig();
    serve({}, false);
    await loadRemoteConfig();
    serve({ disabledBuyProviders: 'cashApp' });
    await loadRemoteConfig();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    expect(filterProvidersByPlatform(ALL_BUY_PROVIDERS, false)).toEqual(['cashApp']);
  });
});
