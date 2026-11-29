import { useSyncExternalStore } from 'react';
import device from './device';
import guide from './guide';
import history from './history';
import home from './home';
import issues from './issues';
import more from './more';
import notifications from './notifications';
import report from './report';
import requests from './requests';
import settings from './settings';
import shell from './shell';
import station from './station';
import stay from './stay';

/** UI languages. Italian is a full UI language (the voice server may still answer in English). */
export const LOCALES = ['en', 'de', 'it', 'fr'] as const;
export type Locale = (typeof LOCALES)[number];
export type Messages = Record<string, string>; // flat keys, '{name}' placeholders
export type AreaMessages = Record<Locale, Messages>;

export const AREAS = {
  shell,
  home,
  stay,
  issues,
  report,
  requests,
  guide,
  settings,
  more,
  history,
  device,
  notifications,
  station,
} satisfies Record<string, AreaMessages>;
export const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

const dict: Record<Locale, Messages> = { en: {}, de: {}, it: {}, fr: {} };
/** Adds messages to the dictionaries. Used for every area file; also handy in tests. */
export function mergeMessages(m: Partial<Record<Locale, Messages>>): void {
  for (const l of LOCALES) Object.assign(dict[l], m[l]);
}
for (const area of Object.values(AREAS)) mergeMessages(area);

let current: Locale = 'en';
let reservation: string | null = null;
const subs = new Set<() => void>();
const storageKey = (id: string) => `arbio.locale.${id}`;

function apply(l: Locale) {
  current = l;
  if (typeof document !== 'undefined') document.documentElement.lang = l;
  for (const cb of subs) cb();
}

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = dict[current][key] ?? dict.en[key];
  if (s === undefined) {
    if (import.meta.env?.DEV) {
      console.warn(`[i18n] missing key ${key}`);
      return key;
    }
    return '';
  }
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}

export const getLocale = (): Locale => current;

/** Persists under the current reservation ('arbio.locale.<reservationId>') and sets <html lang>. */
export function setLocale(l: Locale): void {
  if (reservation)
    try {
      localStorage.setItem(storageKey(reservation), l);
    } catch {
      /* storage blocked */
    }
  apply(l);
}

/** Called by the Shell when a stay loads: saved choice, else the guest's language, else English. */
export function initLocale(reservationId: string, guestLanguage: string): void {
  reservation = reservationId;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(storageKey(reservationId));
  } catch {
    /* storage blocked */
  }
  const lang = guestLanguage.slice(0, 2).toLowerCase();
  apply(isLocale(saved) ? saved : isLocale(lang) ? lang : 'en');
}

/** Forget the current reservation (entry / not-found), so setLocale stops persisting to its key. */
export function clearLocaleReservation(): void {
  reservation = null;
}

/** Before a stay is known (entry screens): the browser's language when we have it. */
export function initBrowserLocale(): void {
  reservation = null;
  const nav = typeof navigator === 'undefined' ? 'en' : (navigator.language ?? 'en').slice(0, 2).toLowerCase();
  if (isLocale(nav) && nav !== current) apply(nav);
}

const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};

/** Re-renders the component when the locale changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribe, getLocale, getLocale);
  return t;
}

/** Intl date in the property's time zone, in the current locale (English the European way). */
export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions, timeZone: string): string {
  return new Intl.DateTimeFormat(current === 'en' ? 'en-GB' : current, { ...opts, timeZone }).format(new Date(iso));
}

/** A calendar day ("2026-11-28") in the current locale, independent of time zones. */
export function formatDay(ymd: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }): string {
  return formatDate(`${ymd.slice(0, 10)}T12:00:00Z`, opts, 'UTC');
}

/** Money in integer minor units → "€ 12.50" in the current locale. */
export function formatMoney(amountMinor: number, currency: string): string {
  const locale = current === 'en' ? 'en-GB' : current;
  try {
    const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(amountMinor / 10 ** digits);
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency}`;
  }
}
