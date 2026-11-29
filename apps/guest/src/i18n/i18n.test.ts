import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CategorySchema, GuestFacingStatusSchema } from '@arbio-station/tickets';
import { beforeEach, describe, expect, it } from 'vitest';
import { stageOf } from '../domain/stage';
import { AREAS, formatDate, formatDay, LOCALES, mergeMessages, setLocale, t } from './i18n';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const all = (l: (typeof LOCALES)[number]) => Object.assign({}, ...Object.values(AREAS).map((a) => a[l])) as Record<string, string>;

describe('i18n parity', () => {
  beforeEach(() => setLocale('en'));

  it('every area has identical keys in en/de/it/fr, all prefixed with the area', () => {
    for (const [area, msgs] of Object.entries(AREAS)) {
      const en = Object.keys(msgs.en).sort();
      expect(en.length, area).toBeGreaterThan(0);
      for (const k of en) expect(k.startsWith(`${area}.`), k).toBe(true);
      for (const l of ['de', 'it', 'fr'] as const) expect(Object.keys(msgs[l]).sort(), `${area}.${l}`).toEqual(en);
    }
  });

  it('every translation is non-empty and keeps the same {placeholders}', () => {
    const en = all('en');
    for (const l of LOCALES) {
      const m = all(l);
      for (const [k, v] of Object.entries(m)) {
        expect(v.trim(), `${l} ${k}`).not.toBe('');
        expect(placeholders(v), `${l} ${k}`).toEqual(placeholders(en[k]!));
      }
    }
  });

  it('every literal key used in the app exists', () => {
    const src = resolve(import.meta.dirname, '..');
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const files = walk(src).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes(`${join('src', 'test')}`));
    const en = all('en');
    const used = new Set<string>();
    for (const f of files) {
      for (const m of readFileSync(f, 'utf8').matchAll(/['`]((?:shell|home|stay|issues|report|requests|guide|settings|more|notifications|station)\.[A-Za-z0-9_.]+)['`]/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThan(100);
    expect([...used].filter((k) => !(k in en))).toEqual([]);
  });

  it('keys built at runtime exist for every value the API can send', () => {
    const en = all('en');
    const need = [
      ...CategorySchema.options.map((c) => `report.category.${c}`),
      ...GuestFacingStatusSchema.options.map((s) => `shell.stage.${stageOf({ status: s, timeWindow: null })}`),
      'shell.stage.scheduled',
      ...['first_response', 'update', 'warning', 'offer', 'question', 'resolution'].map((k) => `notifications.kind.${k}`),
      ...['arrival', 'apartment', 'house_rules', 'facilities', 'technical', 'local', 'departure', 'other'].map((k) => `guide.category.${k}`),
      ...['ok', 'out_of_order', 'unknown'].map((k) => `guide.status.${k}`),
      ...['guest_requests_late_checkout', 'guest_requests_early_checkin', 'guest_requests_extension', 'guest_requests_item', 'guest_requests_parking', 'guest_requests_cleaning'].map((k) => `requests.kind.${k}`),
      ...['baby_cot', 'high_chair', 'towels', 'bedding', 'other'].map((k) => `requests.item.${k}`),
      ...['received', 'checking', 'approved', 'declined', 'done'].map((k) => `requests.status.${k}`),
      ...['stay', 'flat', 'services'].map((k) => `requests.group.${k}`),
      ...['no_voice', 'server', 'auth', 'lost'].map((k) => `station.unavailable.${k}`),
      ...['guest', 'station', 'team'].map((k) => `station.author.${k}`),
      ...['missing', 'expired', 'revoked', 'invalid'].map((k) => `shell.access.${k}`),
      ...['key_box', 'smart_lock_code'].map((k) => `stay.backup.kind.${k}`),
      ...['morning', 'afternoon', 'evening'].map((k) => `home.greeting.${k}`),
      ...['home', 'issues', 'requests', 'guide', 'more'].map((k) => `shell.nav.${k}`),
      ...['light', 'dark', 'system'].map((k) => `shell.theme.${k}`),
      ...['open', 'resolved'].flatMap((k) => [`issues.filter.${k}`, `issues.empty.${k}`]),
      ...['gas', 'fire', 'flooding', 'medical', 'locked'].map((k) => `report.emergency.${k}`),
    ];
    expect(need.filter((k) => !(k in en))).toEqual([]);
  });
});

describe('i18n runtime', () => {
  beforeEach(() => setLocale('en'));

  it('translates and falls back to English when a locale misses a key', () => {
    setLocale('de');
    expect(t('shell.nav.home')).toBe('Start');
    mergeMessages({ en: { 'test.onlyEn': 'Only in English' } });
    setLocale('it');
    expect(t('test.onlyEn')).toBe('Only in English');
  });

  it('substitutes {name} placeholders', () => {
    mergeMessages({ en: { 'test.hello': 'Hello, {name}. {n} left.' } });
    expect(t('test.hello', { name: 'Anna', n: 3 })).toBe('Hello, Anna. 3 left.');
  });

  it('formats English the European way (en-GB, 24 h) in the unit zone, and calendar days without zone shifts', () => {
    expect(formatDate('2026-11-28T06:40:00+01:00', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, 'Europe/Berlin')).toBe('28 Nov, 06:40');
    expect(formatDay('2026-11-30', { day: 'numeric', month: 'short' })).toBe('30 Nov');
  });
});
