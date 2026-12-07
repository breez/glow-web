import React from 'react';

const DIGITS = /^(.*?)(\d{1,3}(?: \d{3})*(?:\.\d+)?)(.*)$/s;

/**
 * A fiat amount already written by `formatFiat`, in mono. Only the digit groups
 * take the `word-spacing` that narrows the separator: the gap between a symbol
 * and the number ("1 234.50 €", "USDB 12.00") keeps a full space.
 */
export const FiatAmount: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const match = text.match(DIGITS);
  if (!match) return <span dir="ltr" className={`font-mono ${className}`}>{text}</span>;
  const [, before, digits, after] = match;
  return (
    <span dir="ltr" className={`font-mono ${className}`}>
      {before}
      <span className="[word-spacing:-0.4em]">{digits}</span>
      {after}
    </span>
  );
};

export default FiatAmount;
