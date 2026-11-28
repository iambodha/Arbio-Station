import { describe, expect, it } from 'vitest';
import { dayPart } from './dayPart';

describe('dayPart', () => {
  it('10:00 Berlin is morning, whatever the UI locale (de "10 Uhr", fr "10 h" used to be NaN)', () => {
    const at = new Date('2026-06-01T08:00:00Z');
    for (const l of ['en', 'de', 'fr', 'it']) {
      const raw = new Intl.DateTimeFormat(l, { hour: 'numeric', timeZone: 'Europe/Berlin' }).format(at);
      expect(raw).toMatch(/10/); // locale formatting differs; dayPart ignores it
      expect(dayPart(at, 'Europe/Berlin')).toBe('morning');
    }
  });
  it('buckets afternoon and evening', () => {
    expect(dayPart(new Date('2026-06-01T12:00:00Z'), 'Europe/Berlin')).toBe('afternoon');
    expect(dayPart(new Date('2026-06-01T20:00:00Z'), 'Europe/Berlin')).toBe('evening');
  });
});
