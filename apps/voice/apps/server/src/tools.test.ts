import { describe, expect, it } from 'vitest';
import { isClearYes, isValidTimeZone, localNow, rankGuide } from './tools';
import { scrubPublicQuery } from './concierge';
import { syntheticGuide, TEST_UNIT } from './testing/fakeArbioApi';

describe('spoken answers to "Shall I send this to the Arbio team?"', () => {
  it('counts a clear yes in four languages and never a no', () => {
    for (const yes of ['Yes please', 'yeah, send it', 'Ja, gerne', 'Bitte', 'Oui, d\'accord', 'Sì, certo', 'si', 'ok go ahead']) expect(isClearYes(yes), yes).toBe(true);
    for (const no of ['No, please don\'t', 'Nein, bitte nicht', 'Non merci', 'no grazie', 'Not now', 'je ne sais pas si', 'please wait, I am not sure', 'the heater is broken']) expect(isClearYes(no), no).toBe(false);
  });
});

describe('apartment facts from the guide', () => {
  it('ranks guide entries by the query and returns speakable house sources for the unit', () => {
    const sources = rankGuide(syntheticGuide, 'boiler shows F.28, heating', TEST_UNIT, 'en');
    expect(sources[0]).toMatchObject({ id: 'guide:kn-heating', kind: 'house', unitId: TEST_UNIT, maySpeak: true, mayDisplay: true });
    expect(rankGuide(syntheticGuide, 'the', TEST_UNIT, 'en')).toEqual([]);
    expect(rankGuide(syntheticGuide, 'opera tickets', TEST_UNIT, 'en')).toEqual([]);
  });

  it('formats "now" in the unit\'s own time zone, across summer time (no fixed +01:00)', () => {
    expect(localNow('Europe/Berlin', Date.parse('2026-01-15T23:30:00Z'))).toMatchObject({ date: '2026-01-16', time: '00:30' });
    expect(localNow('Europe/Berlin', Date.parse('2026-07-15T22:30:00Z'))).toMatchObject({ date: '2026-07-16', time: '00:30' });
    expect(localNow('Europe/Vienna', Date.parse('2026-07-15T10:00:00Z')).time).toBe('12:00');
    expect(isValidTimeZone('Europe/Rome')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(localNow('Mars/Olympus', Date.parse('2026-07-15T10:00:00Z')).time).toBe('10:00');
  });
});

describe('public web queries', () => {
  it('strips private tokens before a query leaves', () => {
    const scrubbed = scrubPublicQuery('weather for rsv-0123456789ab, mail me at guest@example.com, door code 4711, https://x.example/a 123456789');
    expect(scrubbed).not.toMatch(/rsv-|@|code|4711|https|123456789/);
    expect(scrubbed).toContain('weather');
  });
});
