import { describe, expect, it } from 'vitest';
import { stayFixture } from '../test/fixtures';
import { localDate, nextDay, nightOf, nightsBetween, stayDay } from './stay';

describe('stay dates', () => {
  it('local date respects the unit zone (23:30 UTC is the next day in Berlin)', () => {
    expect(localDate(new Date('2026-11-27T23:30:00Z'), 'Europe/Berlin')).toBe('2026-11-28');
    expect(stayDay('2026-11-27T23:30:00Z', 'Europe/Berlin')).toBe('2026-11-28');
    expect(stayDay('2026-11-28', 'Europe/Berlin')).toBe('2026-11-28');
  });

  it('night X of N, clamped, only in house', () => {
    const s = stayFixture({ stay: { checkIn: '2026-11-26', checkOut: '2026-11-30', nights: 4, status: 'in_house' } });
    expect(nightOf(s, new Date('2026-11-28T10:00:00Z'))).toEqual({ current: 3, total: 4 });
    expect(nightOf(s, new Date('2026-12-03T10:00:00Z'))).toEqual({ current: 4, total: 4 });
    expect(nightOf(stayFixture({ stay: { status: 'upcoming' } }), new Date('2026-11-28T10:00:00Z'))).toBeNull();
  });

  it('next day and nights between', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nightsBetween('2026-11-30', '2026-12-02')).toBe(2);
  });
});
