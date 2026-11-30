/**
 * Builds a lockdown step from its translation. The value comes from a
 * contributed JSON file, so it reaches the DOM only as text: `<strong>` pairs
 * become elements and anything else, markup included, stays literal.
 */
export function renderLockdownStep(step: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'text-sm text-spark-text-primary leading-snug';
  // Odd parts sit between <strong> and </strong>.
  step.split(/<\/?strong>/).forEach((part, i) => {
    if (i % 2 === 0) return span.append(part);
    const strong = document.createElement('strong');
    strong.className = 'font-semibold';
    strong.textContent = part;
    span.append(strong);
  });
  return span;
}
