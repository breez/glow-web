import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FiatAmount } from './FiatAmount';

describe('FiatAmount', () => {
  it('narrows only the digit groups, so the symbol keeps a full space', () => {
    const html = renderToStaticMarkup(<FiatAmount text={'-1 234.50 €'} />);
    expect(html).toContain('-<span class="[word-spacing:-0.4em]">1 234.50</span> €');
  });

  it('leaves text without an amount untouched', () => {
    expect(renderToStaticMarkup(<FiatAmount text="N/A" />)).not.toContain('word-spacing');
  });
});
