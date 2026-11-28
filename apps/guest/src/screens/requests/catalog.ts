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
