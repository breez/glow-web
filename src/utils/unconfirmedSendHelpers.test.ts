import { describe, expect, it } from 'vitest';
import type { Payment } from '@breeztech/breez-sdk-spark';
import { splitUnconfirmedSends } from './unconfirmedSendHelpers';
import type { UnconfirmedSend } from '../services/unconfirmedSends';

const send = (paymentId: string, sentAt = 1): UnconfirmedSend =>
  ({ paymentId, invoice: 'lnbc1', amountSats: 5000, lnAddress: 'a@b.c', sentAt });
const payment = (id: string, status: Payment['status']) =>
  ({ id, status, paymentType: 'send', method: 'lightning', amount: 5000n, fees: 0n, timestamp: 1 }) as Payment;

describe('splitting unconfirmed sends from the payments list', () => {
  it('shows a send the SDK does not list from what the wallet remembered', () => {
    const { unconfirmed, rest } = splitUnconfirmedSends([payment('other', 'completed')], [send('p1')]);
    expect(unconfirmed).toEqual([expect.objectContaining({ id: 'p1', status: 'pending', isUnconfirmedSend: true, amount: 5000n })]);
    expect(rest.map(p => p.id)).toEqual(['other']);
  });

  it("shows the SDK's own row, once, while it lists the send as pending", () => {
    const listed = payment('p1', 'pending');
    const { unconfirmed, rest } = splitUnconfirmedSends([listed], [send('p1')]);
    expect(unconfirmed).toEqual([listed]);
    expect(rest).toEqual([]);
  });

  it('leaves a send the SDK lists as settled in the payments', () => {
    const listed = payment('p1', 'completed');
    const { unconfirmed, rest } = splitUnconfirmedSends([listed], [send('p1')]);
    expect(unconfirmed).toEqual([]);
    expect(rest).toEqual([listed]);
  });

  it('lists the newest send first', () => {
    const { unconfirmed } = splitUnconfirmedSends([], [send('old', 1), send('new', 2)]);
    expect(unconfirmed.map(p => p.id)).toEqual(['new', 'old']);
  });
});
