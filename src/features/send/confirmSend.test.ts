import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BreezSdk } from '@breeztech/breez-sdk-spark';
import { settleUnconfirmedSends } from './confirmSend';
import { clearUnconfirmedSends, getUnconfirmedSends, rememberUnconfirmedSend } from '@/services/unconfirmedSends';

const SENT_AT = 1_000;
const NOT_FOUND = new Error('Invalid input: Not found');

function wallet(overrides: Partial<Record<keyof BreezSdk, unknown>>): BreezSdk {
  return {
    getPayment: vi.fn().mockRejectedValue(NOT_FOUND),
    fetchLightningSendStatus: vi.fn().mockResolvedValue({}),
    ...overrides,
  } as unknown as BreezSdk;
}

describe('settling a send whose outcome was unknown', () => {
  beforeEach(() => {
    clearUnconfirmedSends();
    rememberUnconfirmedSend({ paymentId: 'p1', invoice: 'lnbc1', amountSats: 5000, sentAt: SENT_AT });
  });

  it.each(['completed', 'failed'])('hands it to the SDK once it lists it as %s', async (status) => {
    const w = wallet({ getPayment: vi.fn().mockResolvedValue({ payment: { status } }) });
    expect(await settleUnconfirmedSends(w, SENT_AT + 60)).toBe(true);
    expect(getUnconfirmedSends()).toEqual([]);
  });

  it('keeps it while the SDK lists it as pending', async () => {
    const w = wallet({ getPayment: vi.fn().mockResolvedValue({ payment: { status: 'pending' } }) });
    expect(await settleUnconfirmedSends(w, SENT_AT + 60)).toBe(false);
    expect(getUnconfirmedSends()).toHaveLength(1);
  });

  it('keeps it until a sync has reached the operators since the send', async () => {
    const w = wallet({});
    expect(await settleUnconfirmedSends(w, undefined)).toBe(false);
    expect(await settleUnconfirmedSends(w, SENT_AT - 1)).toBe(false);
    expect(w.fetchLightningSendStatus).not.toHaveBeenCalled();
    expect(getUnconfirmedSends()).toHaveLength(1);
  });

  it.each([undefined, 'failed'])('drops it as not sent when the operators report %s', async (status) => {
    const w = wallet({ fetchLightningSendStatus: vi.fn().mockResolvedValue({ status }) });
    expect(await settleUnconfirmedSends(w, SENT_AT + 60)).toBe(true);
    expect(w.fetchLightningSendStatus).toHaveBeenCalledWith({ invoice: 'lnbc1' });
    expect(getUnconfirmedSends()).toEqual([]);
  });

  it.each(['pending', 'completed'])('keeps it when the operators report %s but the SDK does not list it', async (status) => {
    const w = wallet({ fetchLightningSendStatus: vi.fn().mockResolvedValue({ status }) });
    expect(await settleUnconfirmedSends(w, SENT_AT + 60)).toBe(false);
    expect(getUnconfirmedSends()).toHaveLength(1);
  });

  it('keeps it when the operators cannot be reached', async () => {
    const w = wallet({ fetchLightningSendStatus: vi.fn().mockRejectedValue(new Error('Load failed')) });
    expect(await settleUnconfirmedSends(w, SENT_AT + 60)).toBe(false);
    expect(getUnconfirmedSends()).toHaveLength(1);
  });
});
