import type { Payment } from '@breeztech/breez-sdk-spark';
import type { UnconfirmedSend } from '../services/unconfirmedSends';
import type { ExtendedPayment } from './depositHelpers';

/** A remembered send as a payments-list row, until the SDK lists it. */
function toPayment(send: UnconfirmedSend): ExtendedPayment {
  return {
    id: send.paymentId,
    paymentType: 'send',
    status: 'pending',
    amount: BigInt(send.amountSats),
    fees: BigInt(0),
    timestamp: send.sentAt,
    method: 'lightning',
    isUnconfirmedSend: true,
    details: {
      type: 'lightning',
      description: send.description,
      invoice: send.invoice,
      destinationPubkey: '',
      htlcDetails: { paymentHash: '', expiryTime: 0, status: 'waitingForPreimage' },
      lnurlPayInfo: send.lnAddress ? { lnAddress: send.lnAddress, comment: send.description } : undefined,
    },
  };
}

/**
 * Splits the list so each send whose outcome is unknown shows once, under
 * Unconfirmed: as the SDK's own row once it lists the send as pending, and
 * from what the wallet remembered before that. A send the SDK lists as
 * settled stays in the rest.
 */
export function splitUnconfirmedSends<T extends Payment>(
  transactions: T[],
  sends: UnconfirmedSend[],
): { unconfirmed: (T | ExtendedPayment)[]; rest: T[] } {
  if (sends.length === 0) return { unconfirmed: [], rest: transactions };
  const ids = new Set(sends.map(s => s.paymentId));
  const listed = new Map(transactions.filter(tx => ids.has(tx.id)).map(tx => [tx.id, tx]));
  const unconfirmed: (T | ExtendedPayment)[] = [];
  for (const send of [...sends].sort((a, b) => b.sentAt - a.sentAt)) {
    const tx = listed.get(send.paymentId);
    if (!tx) unconfirmed.push(toPayment(send));
    else if (tx.status === 'pending') unconfirmed.push(tx);
  }
  const rest = transactions.filter(tx => !(ids.has(tx.id) && tx.status === 'pending'));
  return { unconfirmed, rest };
}
