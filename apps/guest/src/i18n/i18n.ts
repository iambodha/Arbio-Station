import { useSyncExternalStore } from 'react';
import { LocaleSchema } from '../domain/types';
import type { Locale } from '../domain/types';
import shell from './shell';
import home from './home';
import stay from './stay';
import issues from './issues';
import report from './report';
import requests from './requests';
import guide from './guide';
import settings from './settings';
import more from './more';
import notifications from './notifications';
import history from './history';
import station from './station';
import device from './device';

export type Messages = Record<string, string>; // flat keys, '{name}' placeholders
export type AreaMessages = Record<Locale, Messages>;

export const AREAS = { shell, home, stay, issues, report, requests, guide, settings, more, notifications, history, station, device } satisfies Record<string, AreaMessages>;
export const LOCALES = LocaleSchema.options;

const dict: Record<Locale, Messages> = { en: {}, de: {}, it: {}, fr: {} };
/** Adds messages to the dictionaries. Used for every area file; also handy in tests. */
export function mergeMessages(m: Partial<Record<Locale, Messages>>): void {
  for (const l of LOCALES) Object.assign(dict[l], m[l]);
}
Object.values(AREAS).forEach(mergeMessages);

let current: Locale = 'en';
let reservation: string | null = null;
const subs = new Set<() => void>();
const storageKey = (id: string) => `arbio.locale.${id}`;

function apply(l: Locale) {
  current = l;
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  subs.forEach(cb => cb());
}

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = dict[current][key] ?? dict.en[key];
  if (s === undefined) {
    if (import.meta.env?.DEV) { console.warn(`[i18n] missing key ${key}`); return key; }
    return '';
  }
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}

export const getLocale = (): Locale => current;

/** Persists under the current reservation ('arbio.locale.<reservationId>') and sets <html lang>. */
export function setLocale(l: Locale): void {
  if (reservation) try { localStorage.setItem(storageKey(reservation), l); } catch { /* storage blocked */ }
  apply(l);
}

/** Called by the Shell when a reservation loads: saved choice, else the guest's preferred language. */
export function initLocale(reservationId: string, fallback: Locale): void {
  reservation = reservationId;
  let saved: string | null = null;
  try { saved = localStorage.getItem(storageKey(reservationId)); } catch { /* storage blocked */ }
  const p = LocaleSchema.safeParse(saved);
  apply(p.success ? p.data : fallback);
}

/** Forget the current reservation (entry / not-found), so setLocale stops persisting to its key. */
export function clearLocaleReservation(): void { reservation = null; }

const subscribe = (cb: () => void) => { subs.add(cb); return () => void subs.delete(cb); };

/** Re-renders the component when the locale changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribe, getLocale, getLocale);
  return t;
}

/** Intl date in the unit's city zone (Europe/Berlin or Europe/Vienna), in the current locale. */
export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions, timeZone: string): string {
  return new Intl.DateTimeFormat(current === 'en' ? 'en-GB' : current, { ...opts, timeZone }).format(new Date(iso));
}
