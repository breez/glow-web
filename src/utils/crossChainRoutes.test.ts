import { describe, it, expect } from 'vitest';
import type { CrossChainRoutePair } from '@breeztech/breez-sdk-spark';
import { landsInThisWallet } from './crossChainRoutes';

describe('landsInThisWallet', () => {
  const USDB = 'btkn1usdb';
  const route = (...assets: ({ type: 'bitcoin' } | { type: 'token'; tokenIdentifier: string })[]) =>
    ({ acceptedAssets: assets.map(asset => ({ asset })) }) as unknown as CrossChainRoutePair;

  it('keeps a route that lands bitcoin', () => {
    expect(landsInThisWallet(route({ type: 'bitcoin' }), null)).toBe(true);
    expect(landsInThisWallet(route({ type: 'bitcoin' }), USDB)).toBe(true);
  });

  it('drops a token-only route in sats mode', () => {
    expect(landsInThisWallet(route({ type: 'token', tokenIdentifier: USDB }), null)).toBe(false);
  });

  it('keeps a token-only route once the USD balance holds that token', () => {
    expect(landsInThisWallet(route({ type: 'token', tokenIdentifier: USDB }), USDB)).toBe(true);
    expect(landsInThisWallet(route({ type: 'token', tokenIdentifier: 'btkn1other' }), USDB)).toBe(false);
  });
});
