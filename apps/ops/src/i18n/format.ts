import type { NextActor } from '@arbio-station/tickets';
import type { MessageKey } from './en';
import { hasKey, type OpsLocale, type T } from './i18n';

const TAG: Record<OpsLocale, string> = { en: 'en-GB', de: 'de-DE' };
const cache = new Map<string, Intl.DateTimeFormat>();
const fmt = (loc: OpsLocale, opts: Intl.DateTimeFormatOptions) => {
  const key = `${loc}|${JSON.stringify(opts)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(TAG[loc], opts);
    cache.set(key, f);
  }
  return f;
};
const valid = (iso: string | null | undefined): iso is string => !!iso && !Number.isNaN(Date.parse(iso));

/** Staff see times in their own time zone (the browser's); the API sends UTC. */
export const dateTime = (iso: string | null | undefined, loc: OpsLocale): string =>
  valid(iso) ? fmt(loc, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '—';

export const dateOnly = (iso: string | null | undefined, loc: OpsLocale): string =>
  valid(iso) ? fmt(loc, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : '—';

export const timeOnly = (iso: string | null | undefined, loc: OpsLocale): string =>
  valid(iso) ? fmt(loc, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)) : '—';

/** Time only for today, "Thu 18:40" otherwise (timeline stamps). */
export const stamp = (iso: string, loc: OpsLocale, now: Date = new Date()): string => {
  if (!valid(iso)) return '—';
  const d = new Date(iso);
  const day = fmt(loc, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return day.format(d) === day.format(now)
    ? timeOnly(iso, loc)
    : fmt(loc, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
};

/** "5m", "3h", "2d" since `iso`. */
export const ago = (iso: string, now: Date, t: T): string => {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (m < 1) return t('time.now');
  if (m < 60) return t('time.minutes', { n: m });
  if (m < 1440) return t('time.hours', { n: Math.round(m / 60) });
  return t('time.days', { n: Math.round(m / 1440) });
};

export type SlaTone = 'none' | 'amber' | 'red';
const pad = (n: number) => String(n).padStart(2, '0');

/** Time left until `dueAt` as hh:mm (negative when overdue). Red under 45 min, amber under 2 h. */
export function sla(dueAt: string | null, now: Date): { text: string; tone: SlaTone; overdue: boolean } {
  if (!valid(dueAt)) return { text: '—', tone: 'none', overdue: false };
  const ms = Date.parse(dueAt) - now.getTime();
  const mins = Math.floor(Math.abs(ms) / 60_000);
  const text = `${ms < 0 ? '−' : ''}${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  return { text, tone: ms < 45 * 60_000 ? 'red' : ms < 2 * 3_600_000 ? 'amber' : 'none', overdue: ms < 0 };
}

/** Label for an enum value with a dictionary prefix, falling back to the raw value made readable. */
export const label = (t: T, prefix: string, value: string | null | undefined): string => {
  if (!value) return '—';
  const key = `${prefix}.${value}`;
  return hasKey(key) ? t(key as MessageKey) : value.replaceAll('_', ' ');
};

export const teamLabel = (t: T, team: string | null | undefined) => label(t, 'team', team);

/** Who acts next, in one line. */
export function nextActorText(t: T, a: NextActor | null, names: ReadonlyMap<string, string> = new Map()): string {
  if (!a) return '—';
  switch (a.kind) {
    case 'team':
      return teamLabel(t, a.id);
    case 'person':
      return names.get(a.id) ?? a.id;
    case 'guest':
      return t('actor.guest');
    case 'external_party':
      return a.id;
  }
}

export const bytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
