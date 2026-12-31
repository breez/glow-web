import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SuccessAction } from '@breeztech/breez-sdk-spark';
import { SuccessActionContent } from './SuccessActionContent';

const link = (url: string): SuccessAction => ({
  type: 'url',
  data: { description: 'Your order', url, matchesCallbackDomain: true },
});

describe('SuccessActionContent', () => {
  it('shows a plain message', () => {
    render(<SuccessActionContent action={{ type: 'message', data: { message: 'Thank you!' } }} />);
    expect(screen.getByText('Thank you!')).toBeInTheDocument();
  });

  it('shows a link under its title, with a button that opens it', () => {
    render(<SuccessActionContent action={link('https://example.com/order/1')} />);
    expect(screen.getByText('Your order')).toBeInTheDocument();
    expect(screen.getByText('https://example.com/order/1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open URL' })).toBeInTheDocument();
  });

  it('does not offer to open a link that is not a web page', () => {
    render(<SuccessActionContent action={link('javascript://example.com/%0aalert(1)')} />);
    expect(screen.getByText('Your order')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
