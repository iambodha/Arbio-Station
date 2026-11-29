import { describe, expect, it } from 'vitest';
import { toGuestView } from '../../test/legacy/toGuestView';
import { stayDays } from './stayDays';

const anna = toGuestView('rsv-3eeb36b503f1')!;

describe('stayDays', () => {
  it('lists today through departure in the unit zone', () => {
    const d = stayDays(anna, new Date('2026-11-28T10:00:00+01:00'));
    expect(d[0]).toBe('2026-11-28');
    expect(d.at(-1)).toBe(anna.departure);
    expect(new Set(d).size).toBe(d.length);
  });
  it('uses the unit zone date, not UTC (23:30 UTC is already tomorrow in Berlin)', () => {
    expect(stayDays(anna, new Date('2026-11-28T23:30:00Z'))[0]).toBe('2026-11-29');
  });
  it('is empty after departure', () => {
    expect(stayDays(anna, new Date('2027-01-01T10:00:00+01:00'))).toEqual([]);
  });
});
