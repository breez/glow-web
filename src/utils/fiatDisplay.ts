/** What the runtime writes for a currency in the user's language ($, €, ₺), or its code when it has no symbol. */
function runtimeSymbol(currencyId: string, language: string): string {
  try {
    const part = new Intl.NumberFormat(language, { style: 'currency', currency: currencyId, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    return part?.value ?? currencyId;
  } catch {
    return currencyId;
  }
}

/** A currency's long name in the user's language. `fallback` is the SDK's English name, kept when the runtime cannot translate. */
export function fiatName(currencyId: string, language: string, fallback: string): string {
  try {
    return new Intl.DisplayNames(language, { type: 'currency', fallback: 'none' }).of(currencyId) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Currencies whose official sign the runtime does not know yet: it gives the code. The signs are U+20C3
 * (UAE dirham) and U+20C1 (Saudi riyal). Few system fonts carry them, so the app ships a font for those
 * two code points (`Glow Currency Signs`, in src/index.css).
 */
const SYMBOL_OVERRIDES: Record<string, string> = { AED: '\u20C3', SAR: '\u20C1' };

/**
 * The one way a currency is written as a symbol. The SDK's symbol leads because the balance header and
 * amounts already use it, then the runtime's, and a currency that officially goes by its code (CHF) keeps it.
 */
export function currencySymbol(currencyId: string, language: string, sdkSymbol?: string | null): string {
  return SYMBOL_OVERRIDES[currencyId] ?? (sdkSymbol || runtimeSymbol(currencyId, language));
}
