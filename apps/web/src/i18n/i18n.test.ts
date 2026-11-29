import { beforeEach, describe, expect, it } from 'vitest';
import { AREAS, formatDate, LOCALES, mergeMessages, setLocale, t } from './i18n';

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

  it('includes history, device, roadmap, shell entry/notFound, station photo/voice/ai, and stay/requests keys in all locales', () => {
    const requiredKeys = [
      'history.title',
      'device.title',
      'more.history.title',
      'more.device.title',
      'more.roadmap.title',
      'more.roadmap.intro',
      'more.roadmap.1.title',
      'more.roadmap.1.body',
      'more.roadmap.6.title',
      'more.roadmap.6.body',
      'shell.entry.title',
      'shell.notFound.bookingTitle',
      'shell.notFound.bookingBody',
      'station.author.ai',
      'station.photo',
      'station.photo.type',
      'station.photo.size',
      'station.photo.error',
      'station.voice.listening',
      'station.voice.paused',
      'station.voice.connecting',
      'station.voice.unavailable',
      'stay.wifi.ended',
      'stay.backup.notCheckedIn',
      'stay.backup.rateLimited',
      'requests.night.one',
      'requests.night.other',
    ];
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const key of requiredKeys) {
        const val = t(key);
        expect(val, `${locale}:${key}`).not.toBe('');
        expect(val, `${locale}:${key}`).not.toBe(key);
      }
    }
  });

  it('translates to German', () => {
    setLocale('de');
    expect(t('shell.nav.home')).toBe('Start');
    expect(t('history.title')).toBe('Verlauf');
    expect(t('device.title')).toBe('Station-Gerät');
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
