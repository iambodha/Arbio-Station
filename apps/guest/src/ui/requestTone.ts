import type { GuestRequest } from '@arbio-station/api-client';
import type { DotTone } from '@arbio-station/ui';

/** Dot colour per request status: amber while Arbio works on it, ink when settled, ring when not possible. */
export const REQUEST_TONE: Record<GuestRequest['status'], DotTone> = {
  received: 'amber',
  checking: 'amber',
  approved: 'ink',
  done: 'ink',
  declined: 'ring',
};

export const isActiveRequest = (r: GuestRequest): boolean => r.status === 'received' || r.status === 'checking';
