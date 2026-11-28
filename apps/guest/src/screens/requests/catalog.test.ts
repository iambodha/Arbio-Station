import { describe, expect, it } from 'vitest';
import type { GuestStayView } from '../../domain/types';
import type { StayRequest } from '../../clients/types';
import { REQUEST_CATALOG, parkingInstructionsVisible } from './catalog';

const req = (status: StayRequest['status']) => ({ kind: 'parking', status }) as StayRequest;
const stay = (lifecycle: GuestStayView['lifecycle']) => ({ lifecycle }) as GuestStayView;
const shown = (l: GuestStayView['lifecycle']) => REQUEST_CATALOG.filter(c => c.showWhen(stay(l))).map(c => c.kind);

describe('requests catalog', () => {
  it('shows parking instructions only once confirmed (paid)', () => {
    for (const s of ['draft', 'requested', 'available', 'awaiting_payment', 'declined', 'unavailable'] as const)
      expect(parkingInstructionsVisible(req(s))).toBe(false);
    expect(parkingInstructionsVisible(req('confirmed'))).toBe(true);
  });
  it('post-checkout shows only invoice and change_booking', () => {
    expect(shown('post_checkout')).toEqual(['invoice', 'change_booking']);
    expect(shown('during_stay')).toContain('parking');
  });
  it('uses Arbio page prices (30 EUR, proposed)', () => {
    const price = (k: string) => REQUEST_CATALOG.find(c => c.kind === k)?.price;
    expect(price('late_checkout')).toEqual({ amount: 30 });
    expect(price('early_checkin')).toEqual({ amount: 30 });
  });
});
