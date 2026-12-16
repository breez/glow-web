// Lightning sends whose response was lost, kept until the network says what
// became of them. The SDK may not list such a send until a sync reaches the
// operators, so the wallet remembers it here to show it as unconfirmed rather
// than not at all.

const UNCONFIRMED_SENDS_KEY = 'unconfirmed_sends_v1';

export interface UnconfirmedSend {
  /** The send's idempotency key, which is also its payment id. */
  paymentId: string;
  /** The bolt11 invoice paid, used to ask the operators about the send. */
  invoice: string;
  amountSats: number;
  /** Lightning address paid, when the send went to one. */
  lnAddress?: string;
  /** The invoice's own description, when it has one. */
  description?: string;
  /** When the send was made, in seconds since the Unix epoch. */
  sentAt: number;
}

let cached: UnconfirmedSend[] | null = null;
const listeners = new Set<() => void>();

/** Calls `listener` whenever the list changes. Returns the unsubscribe. */
export function subscribeUnconfirmedSends(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isUnconfirmedSend(value: unknown): value is UnconfirmedSend {
  const v = value as UnconfirmedSend;
  return typeof v === 'object' && v !== null
    && typeof v.paymentId === 'string'
    && typeof v.invoice === 'string'
    && typeof v.amountSats === 'number'
    && typeof v.sentAt === 'number';
}

export function getUnconfirmedSends(): UnconfirmedSend[] {
  if (cached !== null) return cached;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(UNCONFIRMED_SENDS_KEY) ?? '[]');
    cached = Array.isArray(parsed) ? parsed.filter(isUnconfirmedSend) : [];
  } catch {
    cached = [];
  }
  return cached;
}

function save(sends: UnconfirmedSend[]): void {
  cached = sends;
  listeners.forEach(listener => listener());
  try {
    localStorage.setItem(UNCONFIRMED_SENDS_KEY, JSON.stringify(sends));
  } catch { /* storage full or blocked: the list still holds for this session */ }
}

export function rememberUnconfirmedSend(send: UnconfirmedSend): void {
  save([...getUnconfirmedSends().filter(s => s.paymentId !== send.paymentId), send]);
}

export function forgetUnconfirmedSend(paymentId: string): void {
  const sends = getUnconfirmedSends();
  if (sends.some(s => s.paymentId === paymentId)) {
    save(sends.filter(s => s.paymentId !== paymentId));
  }
}

/** Wipe the list. Used on logout: it belongs to one wallet. */
export function clearUnconfirmedSends(): void {
  cached = [];
  localStorage.removeItem(UNCONFIRMED_SENDS_KEY);
  listeners.forEach(listener => listener());
}
