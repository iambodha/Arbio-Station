import { describe, expect, it } from 'vitest';
import { localDate, nextDay, nightOf, nightsBetween, shiftTime } from './stay';

const stay = {
  stage: 'in_stay' as const,
  timeZone: 'Europe/Berlin',
  checkIn: { date: '2026-11-27', time: '15:00', at: '2026-11-27T14:00:00.000Z' },
  checkOut: { date: '2026-11-30', time: '11:00', at: '2026-11-30T10:00:00.000Z' },
};

describe('stay display helpers', () => {
  it('counts nights in the property time zone, only while in the stay', () => {
    expect(nightOf(stay, new Date('2026-11-28T09:00:00Z'))).toEqual({ current: 2, total: 3 });
    // 23:30 UTC on the 28th is already the 29th in Berlin.
    expect(nightOf(stay, new Date('2026-11-28T23:30:00Z'))).toEqual({ current: 3, total: 3 });
    expect(nightOf({ ...stay, stage: 'pre_arrival' }, new Date('2026-11-28T09:00:00Z'))).toBeNull();
  });

  it('days, nights and shifted times', () => {
    expect(localDate(new Date('2026-11-28T23:30:00Z'), 'Europe/Berlin')).toBe('2026-11-29');
    expect(nightsBetween('2026-11-30', '2026-12-03')).toBe(3);
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(shiftTime('11:00', 2)).toBe('13:00');
    expect(shiftTime('15:00', -3)).toBe('12:00');
    expect(shiftTime('23:00', 2)).toBeNull();
  });
});
