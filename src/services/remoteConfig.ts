/**
 * Settings Glow can change without a release, read from the hosted
 * public/config.json. Native builds bundle public/ too, so this fetches the
 * deployed copy by its absolute URL rather than the bundled one.
 *
 * Read once at launch. Until it loads, or if it never does, everything is
 * on: an offline launch behaves as if the file were empty.
 */
const CONFIG_URL = 'https://glow-app.co/config.json';

let disabledBuyProviders: ReadonlySet<string> = new Set();

export function isBuyProviderDisabled(provider: string): boolean {
  return disabledBuyProviders.has(provider);
}

export async function loadRemoteConfig(): Promise<void> {
  try {
    const res = await fetch(CONFIG_URL, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const { disabledBuyProviders: list } = (await res.json()) as { disabledBuyProviders?: unknown };
    if (Array.isArray(list)) disabledBuyProviders = new Set(list.filter((p) => typeof p === 'string'));
  } catch {
    // Offline or unreachable: keep everything on.
  }
}
