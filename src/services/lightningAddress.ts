import type { BreezSdk, LightningAddressInfo } from '@breeztech/breez-sdk-spark';
import { generateRandomName } from '../utils/randomName';

type LightningAddressSdk = Pick<BreezSdk, 'getLightningAddress' | 'checkLightningAddressAvailable' | 'registerLightningAddress'>;

const inFlight = new WeakMap<object, Promise<LightningAddressInfo | undefined>>();

/**
 * The wallet's Lightning address, registered under a random name if it has
 * none yet. Undefined when three names in a row are taken. Calls that overlap
 * share one registration, so the Receive sheet's preload and a buy that needs
 * the address cannot register two different names.
 */
export function ensureLightningAddress(sdk: LightningAddressSdk): Promise<LightningAddressInfo | undefined> {
  const pending = inFlight.get(sdk);
  if (pending) return pending;
  const run = register(sdk).finally(() => inFlight.delete(sdk));
  inFlight.set(sdk, run);
  return run;
}

async function register(sdk: LightningAddressSdk): Promise<LightningAddressInfo | undefined> {
  const existing = await sdk.getLightningAddress();
  if (existing) return existing;
  // A base name, then the same name with a random 4-digit suffix on collision.
  const baseName = generateRandomName();
  for (let attempt = 0; attempt < 3; attempt++) {
    const suffix = attempt === 0 ? '' : String(Math.floor(1000 + Math.random() * 9000));
    const username = baseName + suffix;
    if (await sdk.checkLightningAddressAvailable({ username })) {
      await sdk.registerLightningAddress({ username });
      return sdk.getLightningAddress();
    }
  }
  return undefined;
}
