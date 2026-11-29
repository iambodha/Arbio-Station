import type { GuestStay } from '@arbio-station/api-client';

/** YYYY-MM-DD of an instant in a time zone. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(at);
}

/** A stay date is either a calendar day ("2026-11-28") or an instant; both become the unit's local day. */
export function stayDay(value: string, timeZone: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : localDate(new Date(value), timeZone);
}

const dayNumber = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;

/** Night X of N while in house, else null. */
export function nightOf(stay: GuestStay, now: Date): { current: number; total: number } | null {
  if (stay.stay.status !== 'in_house' || stay.stay.nights < 1) return null;
  const tz = stay.unit.timeZone;
  const n = dayNumber(localDate(now, tz)) - dayNumber(stayDay(stay.stay.checkIn, tz)) + 1;
  return { current: Math.min(Math.max(n, 1), stay.stay.nights), total: stay.stay.nights };
}

/** The day after a stay day (for the extension date picker). */
export function nextDay(ymd: string): string {
  return new Date((dayNumber(ymd) + 1) * 86_400_000).toISOString().slice(0, 10);
}

/** Whole nights between two stay days (b after a). */
export function nightsBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}
