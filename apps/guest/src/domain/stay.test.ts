import { describe, expect, it } from 'vitest';
import { findReservation } from './data';
import { lifecycleOf, nightOf } from './stay';

const at = new Date('2026-11-28T10:00:00+01:00');
const get = (id: string) => findReservation(id)!;

describe('stay maths', () => {
  it('Anna is mid-stay, night 3 of 5', () => {
    expect(lifecycleOf(get('rsv-3eeb36b503f1'), at)).toBe('during_stay');
    expect(nightOf(get('rsv-3eeb36b503f1'), at, 'Europe/Berlin')).toEqual({ current: 3, total: 5 });
  });
  it('Owen has checked out', () => {
    expect(lifecycleOf(get('rsv-4008fed7aa7f'), at)).toBe('post_checkout');
    expect(nightOf(get('rsv-4008fed7aa7f'), at, 'Europe/Berlin')).toBeNull();
  });
  it('Daniel arrives later today', () => {
    expect(lifecycleOf(get('rsv-198d6c3f0eda'), at)).toBe('pre_arrival');
  });
  it('Arjun (Vienna) is mid-stay, night 6 of 7', () => {
    expect(lifecycleOf(get('rsv-42e3c5922f83'), at)).toBe('during_stay');
    expect(nightOf(get('rsv-42e3c5922f83'), at, 'Europe/Vienna')).toEqual({ current: 6, total: 7 });
  });
  it('Laura (Vienna) has not arrived', () => {
    expect(lifecycleOf(get('rsv-0a334b7e3d49'), at)).toBe('pre_arrival');
  });
  it('looks up by external id', () => {
    expect(findReservation(get('rsv-3eeb36b503f1').externalId)?.resourceId).toBe('rsv-3eeb36b503f1');
  });
});
