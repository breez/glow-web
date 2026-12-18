import type { BreezSdk, MtPelerinAmount } from '@breeztech/breez-sdk-spark';
import { ensureLightningAddress } from '../../services/lightningAddress';

/** The currencies Mt Pelerin sells bitcoin for. The SDK refuses any other. */
const MT_PELERIN_CURRENCIES = new Set([
  'AUD', 'CAD', 'CHF', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF',
  'JPY', 'MXN', 'NOK', 'NZD', 'PLN', 'SEK', 'SGD', 'USD', 'ZAR',
]);

/** The dollar values the quick amounts sit nearest, in the currency paid with. */
export const MT_PELERIN_QUICK_AMOUNTS_USD = [50, 100, 200];

/** A unit the amount is typed in: a currency to pay with, or the sats to receive. */
export type MtPelerinUnit = { type: 'fiat'; currency: string } | { type: 'sats' };

/**
 * The units to switch between, first the one to start in: the user's
 * currencies that Mt Pelerin takes, from the one the balance shows onward,
 * then sats. USD stands in when Mt Pelerin takes none of them.
 */
export function mtPelerinUnits(selectedCurrencies: string[], displayCurrency: string): MtPelerinUnit[] {
  const taken = selectedCurrencies.filter((currency) => MT_PELERIN_CURRENCIES.has(currency));
  const start = Math.max(taken.indexOf(displayCurrency), 0);
  const currencies = taken.length > 0 ? [...taken.slice(start), ...taken.slice(0, start)] : ['USD'];
  return [...currencies.map((currency): MtPelerinUnit => ({ type: 'fiat', currency })), { type: 'sats' }];
}

/** The typed amount in whole units, or null if not a positive whole number. */
export function parseMtPelerinAmount(input: string): number | null {
  if (!/^\d+$/.test(input)) return null;
  const amount = Number(input);
  return amount > 0 && Number.isSafeInteger(amount) ? amount : null;
}

/**
 * Mt Pelerin pays to the wallet's Lightning address, and the SDK refuses the
 * purchase without one, so one is registered first if the Receive sheet's
 * preload has not done it.
 */
export async function getMtPelerinUrl(
  sdk: Pick<BreezSdk, 'buyBitcoin' | 'getLightningAddress' | 'checkLightningAddressAvailable' | 'registerLightningAddress'>,
  amount: number,
  unit: MtPelerinUnit,
): Promise<string> {
  const request: MtPelerinAmount = unit.type === 'sats'
    ? { type: 'destination', amountSats: amount }
    : { type: 'source', amount, currency: unit.currency };
  await ensureLightningAddress(sdk);
  const response = await sdk.buyBitcoin({ type: 'mtPelerin', amount: request });
  return response.url;
}
