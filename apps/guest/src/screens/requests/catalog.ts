import type { StayRequest, StayRequestKind } from '../../clients/types';
import type { GuestStayView } from '../../domain/types';

type Entry = { kind: StayRequestKind; price: { amount: number } | null; showWhen: (s: GuestStayView) => boolean };
const post = (s: GuestStayView) => s.lifecycle === 'post_checkout';

// Late checkout / early check-in prices are from Arbio's page, parking is invented for the mock. All proposed until confirmed.
export const REQUEST_CATALOG: Entry[] = [
  { kind: 'late_checkout', price: { amount: 30 }, showWhen: s => !post(s) },
  { kind: 'early_checkin', price: { amount: 30 }, showWhen: s => s.lifecycle === 'pre_arrival' },
  { kind: 'extend', price: null, showWhen: s => !post(s) },
  { kind: 'parking', price: { amount: 18 }, showWhen: s => !post(s) },
  { kind: 'item', price: null, showWhen: s => !post(s) },
  { kind: 'pet', price: null, showWhen: s => !post(s) },
  { kind: 'luggage', price: null, showWhen: s => !post(s) },
  { kind: 'invoice', price: null, showWhen: () => true },
  { kind: 'change_booking', price: null, showWhen: () => true },
];

export function parkingInstructionsVisible(r: StayRequest): boolean {
  return r.status === 'confirmed';
}

export type Outcome = 'available' | 'unavailable' | 'declined' | 'awaiting_payment';
export const ALTERNATIVE = 'Hofgarten Top 12';
export const petAllowed = (s: GuestStayView) => !s.unitName.startsWith('Lindenhof');

/** The mock client only stores 'requested'. The demo "answer" rides in payload.outcome and shows while the stored status is still 'requested'. */
export function outcomeFor(kind: StayRequestKind, stay: GuestStayView, payload: Record<string, unknown>): Outcome | undefined {
  if (kind === 'late_checkout' || kind === 'early_checkin') return 'available';
  if (kind === 'parking') return 'awaiting_payment';
  if (kind === 'extend') return stay.reservationId === 'rsv-42e3c5922f83' && payload.to === '2026-12-07' ? 'unavailable' : 'available';
  if (kind === 'pet') return petAllowed(stay) ? 'available' : 'declined';
  return undefined;
}

export function effectiveStatus(r: StayRequest): StayRequest['status'] {
  const o = r.payload.outcome as Outcome | undefined;
  return r.status === 'requested' && o ? o : r.status;
}
