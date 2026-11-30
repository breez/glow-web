import React from 'react';
import { formatWithSpaces } from '../utils/formatNumber';

/**
 * A sat amount: the ₿ symbol followed by space-grouped thousands.
 *
 * Owns the mono font together with the `word-spacing` that corrects it. Mono
 * gives a space a full character cell, and -0.4em is calibrated against that,
 * so a caller must never be able to set one without the other. Inherits its
 * size, so wrap it to scale. Always left to right: in an RTL layout the ₿ and
 * the digits would otherwise reorder and strand a neighbouring sign.
 *
 * Two displays stay hand-rolled: the balance header positions ₿ absolutely and
 * tightens via `.balance-display`, and the transaction list's token rows carry
 * a symbol that varies per asset.
 */
export const SatAmount: React.FC<{
  sats: number | bigint;
  className?: string;
  /**
   * Marks an estimate with "~", in the ₿'s colour. It hangs outside the box,
   * so a centred amount stays centred on its digits.
   */
  approximate?: boolean;
}> = ({ sats, className = '', approximate = false }) => (
  <span dir="ltr" className={`inline-flex items-center font-mono [word-spacing:-0.4em] ${approximate ? 'relative' : ''} ${className}`}>
    {approximate && <span className="absolute right-full opacity-70">~</span>}
    <span className="text-[0.8em] opacity-70 mr-px">₿</span>
    {/* Gives the box the digits' baseline, not the smaller ₿'s, so it sits level with running text. */}
    <span className="self-baseline">{formatWithSpaces(sats)}</span>
  </span>
);

export default SatAmount;
