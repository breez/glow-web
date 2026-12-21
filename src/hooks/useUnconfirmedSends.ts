import { useSyncExternalStore } from 'react';
import { getUnconfirmedSends, subscribeUnconfirmedSends, type UnconfirmedSend } from '../services/unconfirmedSends';

/** The Lightning sends whose outcome is still unknown, kept current. */
export function useUnconfirmedSends(): UnconfirmedSend[] {
  return useSyncExternalStore(subscribeUnconfirmedSends, getUnconfirmedSends);
}
