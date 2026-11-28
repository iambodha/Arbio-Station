import { describe, expect, it, beforeEach } from 'vitest';
import { AREAS, formatDate, mergeMessages, setLocale, t } from './i18n';

describe('i18n', () => {
  beforeEach(() => setLocale('en'));

  it('every area file has identical keys across en/de/it/fr, all prefixed with the area', () => {
    for (const [area, msgs] of Object.entries(AREAS)) {
      const en = Object.keys(msgs.en).sort();
      expect(en.length, area).toBeGreaterThan(0);
      for (const k of en) expect(k.startsWith(`${area}.`), k).toBe(true);
      for (const l of ['de', 'it', 'fr'] as const) expect(Object.keys(msgs[l]).sort(), `${area}.${l}`).toEqual(en);
    }
  });

  it('translates to German', () => {
    setLocale('de');
    expect(t('shell.nav.home')).toBe('Start');
  });

  it('falls back to English when a locale misses a key', () => {
    mergeMessages({ en: { 'test.onlyEn': 'Only in English' } });
    setLocale('it');
    expect(t('test.onlyEn')).toBe('Only in English');
  });

  it('substitutes {name} placeholders', () => {
    mergeMessages({ en: { 'test.hello': 'Hello, {name}. {n} left.' } });
    expect(t('test.hello', { name: 'Anna', n: 3 })).toBe('Hello, Anna. 3 left.');
  });

  it('formats English dates the European way (en-GB, 24 h) in the unit zone', () => {
    expect(formatDate('2026-11-28T06:40:00+01:00', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, 'Europe/Berlin')).toBe('28 Nov, 06:40');
  });
});
