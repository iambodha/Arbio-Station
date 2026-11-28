import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNow } from '../../domain/clock';
import { resetAllStores } from './store';
import { mockRequests } from './requests';

const ANNA = 'rsv-3eeb36b503f1', ARJUN = 'rsv-42e3c5922f83', LAURA = 'rsv-0a334b7e3d49';

beforeEach(() => { resetAllStores(); setNow('2026-11-28T12:00:00+01:00'); });
afterEach(() => setNow(null));

describe('mock requests', () => {
  it('late check-out comes back available with a proposed price', async () => {
    const r = await mockRequests.create(ANNA, 'late_checkout', { hours: 1 });
    expect(r.status).toBe('available');
    expect(r.price).toEqual({ amount: 30, currency: 'EUR', proposed: true });
  });
  it('parking is held until a stated time and costs a proposed 18 EUR', async () => {
    const r = await mockRequests.create(ARJUN, 'parking', {});
    expect(r.status).toBe('awaiting_payment');
    expect(r.price).toEqual({ amount: 18, currency: 'EUR', proposed: true });
    expect(r.payload.holdUntil).toBe('2026-11-29T11:00:00.000Z');
  });
  it('paying confirms and the price stops being proposed', async () => {
    const r = await mockRequests.create(ARJUN, 'parking', {});
    const p = await mockRequests.respond(r.id, 'pay');
    expect(p.status).toBe('confirmed');
    expect(p.price?.proposed).toBe(false);
  });
  it('Arjun: extending to 7 Dec is unavailable with Hofgarten Top 12 as alternative, also in the seed', async () => {
    const seed = (await mockRequests.list(ARJUN)).find(r => r.kind === 'extend')!;
    expect(seed.status).toBe('unavailable');
    expect(seed.payload.alternative).toBe('Hofgarten Top 12');
    const r = await mockRequests.create(ARJUN, 'extend', { to: '2026-12-07' });
    expect(r.status).toBe('unavailable');
    expect(r.payload.alternative).toBe('Hofgarten Top 12');
    expect((await mockRequests.respond(r.id, 'accept')).status).toBe('confirmed');
  });
  it('other extensions are available; pets are declined in Lindenhof; items are checked by staff', async () => {
    expect((await mockRequests.create(LAURA, 'extend', { to: '2026-12-08' })).status).toBe('available');
    expect((await mockRequests.create(ANNA, 'pet', {})).status).toBe('declined');
    expect((await mockRequests.create(LAURA, 'pet', {})).status).toBe('available');
    expect((await mockRequests.create(LAURA, 'luggage', {})).status).toBe('requested');
  });
});
