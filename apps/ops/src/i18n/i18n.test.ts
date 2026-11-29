import { describe, expect, it } from 'vitest';
import type { TimelineEntry } from '@arbio-station/api-client';
import { entryText } from '../workspace/Timeline';
import { de } from './de';
import { en } from './en';
import { sla, stamp } from './format';
import { translate, type T } from './i18n';

describe('i18n', () => {
  it('German has every English key and no extra ones', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(de)) expect(v.trim(), k).not.toBe('');
  });

  it('keeps the same placeholders in both languages', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(ph(de[k]), k).toEqual(ph(en[k]));
  });

  it('fills placeholders', () => {
    expect(translate('en', 'sheet.showing', { shown: 3, total: 10 })).toBe('3 of 10');
    expect(translate('de', 'sheet.showing', { shown: 3, total: 10 })).toBe('3 von 10');
  });

  it('timeline: English shows the API label; German translates known event types and keeps the line', () => {
    const e: TimelineEntry = { id: 's:1', at: '2026-11-28T08:00:00Z', kind: 'status', eventType: 'StatusChanged', label: 'Status changed from Open to In progress', detail: null, actor: { type: 'staff', id: 'x', name: 'X' }, subticketId: null };
    const t: T = (k, v) => translate('de', k, v);
    expect(entryText(t, 'en', e)).toEqual({ main: e.label, original: null });
    expect(entryText(t, 'de', e)).toEqual({ main: 'Status geändert', original: e.label });
    expect(entryText(t, 'de', { ...e, eventType: 'SomethingNew' })).toEqual({ main: e.label, original: null });
  });

  it('timeline stamps are clock-independent: same instant is "today", a week earlier shows the weekday', () => {
    const now = new Date('2026-11-28T23:30:00Z'); // the 23:00-24:00 UTC window that broke the old test
    expect(stamp(now.toISOString(), 'en', now)).toMatch(/^\d{2}:\d{2}$/);
    expect(stamp('2026-11-21T23:30:00Z', 'en', now)).not.toMatch(/^\d{2}:\d{2}$/);
  });

  it('SLA: red under 45 min, amber under 2 h, negative when overdue', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    expect(sla('2026-11-28T10:30:00Z', now)).toMatchObject({ text: '00:30', tone: 'red', overdue: false });
    expect(sla('2026-11-28T11:30:00Z', now)).toMatchObject({ tone: 'amber' });
    expect(sla('2026-11-28T15:00:00Z', now)).toMatchObject({ tone: 'none' });
    expect(sla('2026-11-28T09:00:00Z', now)).toMatchObject({ text: '−01:00', overdue: true });
    expect(sla(null, now).text).toBe('—');
  });
});
