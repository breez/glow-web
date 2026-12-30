import type { BreezSdk, CrossChainRoutePair, GetInfoResponse, Network, PrepareSendPaymentResponse } from '@breeztech/breez-sdk-spark';
import { Capacitor } from '@capacitor/core';
import i18n from 'i18next';
import { parseCrossChainAmount } from '../../utils/crossChainFormat';
import { formatError } from '../../utils/formatError';
import { getTokenBalance } from '../../utils/tokenFormatting';

/** USDC and the SDK's USD amounts both carry 6 decimals. */
const USD_DECIMALS = 6;

/** Where MoonPay returns the user once the sale exists, with the deposit to send. */
export const SELL_REDIRECT_PATH = '/sell';

/**
 * MoonPay only redirects to https, so native builds and plain-http dev servers
 * come back through the production site, which Android hands to the app as an
 * App Link (glow-app `AndroidManifest.xml`, `public/.well-known/assetlinks.json`).
 */
const SELL_REDIRECT_ORIGIN = 'https://glow-app.co';

/** The publishable key the SDK puts in MoonPay's widget URLs. */
const MOONPAY_API_KEY = 'pk_live_Mx5g6bpD6Etd7T0bupthv7smoTNn2Vr';

/** MoonPay sells on mainnet only, and stays off iOS with the rest of MoonPay (`filterProvidersByPlatform`). */
export const isSellAvailable = (network?: Network): boolean =>
  network === 'mainnet' && Capacitor.getPlatform() !== 'ios';

export function sellRedirectUrl(): string {
  const own = !Capacitor.isNativePlatform() && window.location.protocol === 'https:';
  return `${own ? window.location.origin : SELL_REDIRECT_ORIGIN}${SELL_REDIRECT_PATH}`;
}

export interface SellDeposit {
  transactionId: string;
  /** The USDC MoonPay asked for, as it wrote it: "50.00". */
  amount: string;
  /** MoonPay's Solana deposit address. */
  address: string;
}

/** Whether `url` is MoonPay's return to Glow, complete or not. */
export function isSellRedirect(url: string): boolean {
  try {
    return new URL(url).pathname === SELL_REDIRECT_PATH;
  } catch {
    return false;
  }
}

/** The deposit a MoonPay redirect asks for, or null unless it names all of a USDC-on-Solana one. */
export function parseSellRedirect(url: string): SellDeposit | null {
  if (!isSellRedirect(url)) return null;
  const params = new URL(url).searchParams;
  const transactionId = params.get('transactionId');
  const amount = params.get('baseCurrencyAmount');
  const address = params.get('depositWalletAddress');
  if (params.get('baseCurrencyCode') !== 'usdc_sol' || !transactionId || !address) return null;
  // More decimals than USDC has would be cut off, and a short deposit is refunded to the provider.
  if (!amount || !/^\d+(\.\d{1,6})?$/.test(amount) || parseCrossChainAmount(amount, USD_DECIMALS) === 0n) {
    return null;
  }
  return { transactionId, amount, address };
}

const SALES_KEY = 'moonpaySales';
const DEPOSIT_KEY = 'moonpaySellDeposit';
/** The sale lapses 48 hours after MoonPay creates it, so its redirect can't usefully come later. */
const SALE_WINDOW_MS = 48 * 60 * 60 * 1000;

interface StartedSale {
  /** The id the signer put in the MoonPay link, which MoonPay reports back on the sale. */
  externalId: string;
  startedAt: number;
}

function readStored<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

const isWithinSaleWindow = (since: number, now: number) => now - since < SALE_WINDOW_MS;

const startedSales = (now: number): StartedSale[] =>
  (readStored<StartedSale[]>(SALES_KEY) ?? []).filter((sale) => isWithinSaleWindow(sale.startedAt, now));

/** Remembers the sale a MoonPay link opens, so its redirect can be told from anyone else's. */
export function markSaleStarted(url: string, now = Date.now()): void {
  const externalId = new URL(url).searchParams.get('externalTransactionId');
  if (!externalId) throw new Error('MoonPay sell link has no transaction id');
  localStorage.setItem(SALES_KEY, JSON.stringify([...startedSales(now), { externalId, startedAt: now }]));
}

/** `tried` is a deposit whose send failed or never reported back, so it may have left. */
export type DepositState = 'sent' | 'tried' | null;

const sentKey = (transactionId: string) => `moonpaySellSent:${transactionId}`;

/** MoonPay refunds a second deposit to the provider that delivered it, not to Glow, so each sale pays once. */
export const depositState = (transactionId: string): DepositState =>
  localStorage.getItem(sentKey(transactionId)) as DepositState;

export function markDeposit(transactionId: string, state: NonNullable<DepositState>): void {
  localStorage.setItem(sentKey(transactionId), state);
}

/** Offers the deposit again, for a send that failed before anything left. */
export const unmarkDeposit = (transactionId: string): void => localStorage.removeItem(sentKey(transactionId));

interface StoredDeposit {
  deposit: SellDeposit;
  receivedAt: number;
}

/** The deposit of a sale that still waits for its USDC, for Sell to reopen. */
export function unfinishedDeposit(now = Date.now()): SellDeposit | null {
  const stored = readStored<StoredDeposit>(DEPOSIT_KEY);
  if (!stored || !isWithinSaleWindow(stored.receivedAt, now) || depositState(stored.deposit.transactionId)) return null;
  return stored.deposit;
}

/** Keeps a deposit MoonPay confirmed. */
export function keepDeposit(deposit: SellDeposit, now = Date.now()): void {
  const stored = readStored<StoredDeposit>(DEPOSIT_KEY);
  if (stored?.deposit.transactionId === deposit.transactionId) return;
  localStorage.setItem(DEPOSIT_KEY, JSON.stringify({ deposit, receivedAt: now }));
}

/** Keeps a deposit before MoonPay confirms it, unless another sale is still unfinished. */
export function keepDepositIfNone(deposit: SellDeposit, now = Date.now()): void {
  if (!unfinishedDeposit(now)) keepDeposit(deposit, now);
}

export function forgetDeposit(transactionId: string): void {
  if (readStored<StoredDeposit>(DEPOSIT_KEY)?.deposit.transactionId === transactionId) {
    localStorage.removeItem(DEPOSIT_KEY);
  }
}

/** What MoonPay says about a redirect's sale. `unknown` is one this Glow didn't start, or that is closed. */
export type SaleCheck = 'waiting' | 'paid' | 'unknown';

/**
 * Looks the redirect's sale up at MoonPay. Anyone can link to the redirect path
 * with an address of their own, but only MoonPay's redirect knows the id of a
 * sale that carries this Glow's external id. Throws when MoonPay can't say.
 */
export async function checkSale(deposit: SellDeposit, now = Date.now()): Promise<SaleCheck> {
  const sales = startedSales(now);
  if (sales.length === 0) return 'unknown';
  const response = await fetch(
    `https://api.moonpay.com/v3/sell_transactions/${encodeURIComponent(deposit.transactionId)}?apiKey=${MOONPAY_API_KEY}`,
  ).catch((e: unknown) => {
    // The SDK's kind for the same failure, so both read the same on screen.
    throw Object.assign(new Error(`MoonPay sale lookup failed: ${formatError(e)}`), { kind: 'networkError' });
  });
  if (response.status === 400 || response.status === 404) return 'unknown';
  if (!response.ok) throw new Error(`MoonPay sale lookup failed: ${response.status}`);
  const sale: { externalTransactionId?: unknown; baseCurrencyAmount?: unknown; status?: unknown } = await response.json();
  const isOurs = sales.some(({ externalId }) => externalId === sale.externalTransactionId);
  const amount = Math.round(Number(sale.baseCurrencyAmount) * 10 ** USD_DECIMALS);
  if (!isOurs || amount !== Number(parseCrossChainAmount(deposit.amount, USD_DECIMALS))) return 'unknown';
  if (sale.status === 'waitingForDeposit') return 'waiting';
  return sale.status === 'pending' || sale.status === 'completed' ? 'paid' : 'unknown';
}

/** USD at 6 decimals. */
export interface SellLimits {
  min: bigint;
  max: bigint;
}

/** MoonPay's current USDC-on-Solana sell limits, or null when it can't say (its checkout still enforces them). */
export async function fetchSellLimits(): Promise<SellLimits | null> {
  try {
    const response = await fetch(`https://api.moonpay.com/v3/currencies?apiKey=${MOONPAY_API_KEY}`);
    if (!response.ok) return null;
    const currencies: { code?: string; minSellAmount?: unknown; maxSellAmount?: unknown }[] = await response.json();
    const usdc = currencies.find((c) => c.code === 'usdc_sol');
    if (typeof usdc?.minSellAmount !== 'number' || typeof usdc.maxSellAmount !== 'number') return null;
    // MoonPay takes USDC in cents, so the minimum rounds up and the maximum down.
    const cents = (usd: number, round: (n: number) => number) =>
      BigInt(round(Math.round(usd * 1e6) / 1e4)) * 10_000n;
    return { min: cents(usdc.minSellAmount, Math.ceil), max: cents(usdc.maxSellAmount, Math.floor) };
  } catch {
    return null;
  }
}

/** Why `amount` can't be sold, or null when it can or when neither the limits nor the balance rule it out. */
export function sellAmountError(amount: bigint, limits: SellLimits | null, balance: bigint | null): string | null {
  const overBalance = balance !== null && amount > balance ? i18n.t('critical:send.exceedsBalance') : null;
  if (!limits) return overBalance;
  const format = (usd: bigint) =>
    new Intl.NumberFormat(i18n.language, { style: 'currency', currency: 'USD' }).format(Number(usd) / 1e6);
  if (amount < limits.min) return i18n.t('common:buy.amountBelowMinimum', { min: format(limits.min) });
  if (amount > limits.max) return i18n.t('common:sell.amountAboveMaximum', { max: format(limits.max) });
  return overBalance;
}

/** The balance a deposit would spend, in USD at 6 decimals, or null while it or the rate is unknown. */
export function sellableUsd(
  walletInfo: GetInfoResponse | null,
  stableToken: string | null,
  btcUsdRate: number | undefined,
): bigint | null {
  if (!walletInfo) return null;
  if (stableToken) return getTokenBalance(walletInfo.tokenBalances, stableToken)?.balance ?? 0n;
  return btcUsdRate ? BigInt(Math.floor((walletInfo.balanceSats * btcUsdRate) / 100)) : null;
}

/** What pays the deposit: the USD balance's token, or sats at the BTC/USD rate. */
export type DepositSource =
  | { type: 'token'; tokenIdentifier: string; decimals: number }
  | { type: 'sats'; btcUsdRate: number };

/**
 * The `prepareSendPayment` amount that delivers `usdc` with fees excluded,
 * which the SDK sizes as a USD target. Sats round up: the SDK converts them
 * back to USDC rounding down.
 */
export function depositAmount(usdc: string, source: DepositSource): { amount: bigint; tokenIdentifier?: string } {
  if (source.type === 'token') {
    return { amount: parseCrossChainAmount(usdc, source.decimals), tokenIdentifier: source.tokenIdentifier };
  }
  const micros = Number(parseCrossChainAmount(usdc, USD_DECIMALS));
  let sats = Math.ceil((micros * 100) / source.btcUsdRate);
  // The SDK's own conversion (`convert_sats_to_destination_amount`), so float error can't leave it a unit short.
  if (Math.floor((sats * source.btcUsdRate * 1e6) / 1e8) < micros) sats += 1;
  return { amount: BigInt(sats) };
}

const isUsdcOnSolana = (route: CrossChainRoutePair) =>
  route.asset.toUpperCase() === 'USDC' && route.chain.toLowerCase() === 'solana';

/** Prepares the deposit, refusing a quote that delivers less than MoonPay asked for. */
export async function prepareSellDeposit(
  sdk: Pick<BreezSdk, 'parse' | 'getCrossChainRoutes' | 'prepareSendPayment'>,
  deposit: SellDeposit,
  source: DepositSource,
): Promise<PrepareSendPaymentResponse> {
  const parsed = await sdk.parse(deposit.address);
  if (parsed.type !== 'crossChainAddress') throw new Error('MoonPay deposit address is not a cross-chain address');
  const routes = await sdk.getCrossChainRoutes({ type: 'send', addressDetails: parsed });
  const route = routes.find(isUsdcOnSolana);
  if (!route) throw new Error('No USDC route to Solana');
  const prepared = await sdk.prepareSendPayment({
    paymentRequest: { type: 'crossChain', address: parsed.address, route },
    ...depositAmount(deposit.amount, source),
  });
  const method = prepared.paymentMethod;
  if (method.type !== 'crossChainAddress' || method.estimatedOut < parseCrossChainAmount(deposit.amount, route.decimals)) {
    throw new Error('Quote delivers less than MoonPay asked for');
  }
  return prepared;
}
