import { describe, expect, it } from 'vitest';
import { currencySymbol, fiatName } from './fiatDisplay';

describe('fiat display', () => {
  it('writes the symbol the way the language does', () => {
    expect(currencySymbol('USD', 'en')).toBe('$');
    expect(currencySymbol('EUR', 'en')).toBe('€');
    expect(currencySymbol('TRY', 'tr')).toBe('₺');
  });

  it('names a currency in the language', () => {
    expect(fiatName('EUR', 'de', 'Euro')).toBe('Euro');
    expect(fiatName('USD', 'de', 'US Dollar')).toBe('US-Dollar');
    expect(fiatName('USD', 'tr', 'US Dollar')).toBe('ABD doları');
  });

  it('keeps the SDK name for a code the runtime does not know', () => {
    expect(fiatName('ZZZ', 'de', 'Custom')).toBe('Custom');
    expect(currencySymbol('not-a-code', 'en')).toBe('not-a-code');
  });

  it('writes the dirham and riyal with their official signs, where the runtime has only the code', () => {
    expect(currencySymbol('AED', 'en')).toBe('\u20C3');
    expect(currencySymbol('AED', 'en', 'AED')).toBe('\u20C3');
    expect(currencySymbol('SAR', 'en')).toBe('\u20C1');
  });

  it('prefers the SDK symbol, and keeps a code where the currency officially goes by it', () => {
    expect(currencySymbol('CAD', 'en', 'CA$')).toBe('CA$');
    expect(currencySymbol('CHF', 'en')).toBe('CHF');
  });
});
