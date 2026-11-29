import type { GuestStay } from '@arbio-station/contracts';

/** Display helpers over the server's GuestStay. No business rules: stage, wifi, codes come from the API. */

/** YYYY-MM-DD of an instant in a time zone. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(at);
}

const dayNumber = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;

/** Whole nights between two stay days (b after a). */
export function nightsBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

/** The day after a stay day (for the extension date picker). */
export function nextDay(ymd: string, days = 1): string {
  return new Date((dayNumber(ymd) + days) * 86_400_000).toISOString().slice(0, 10);
}

/** "Night X of N" while the server says the guest is in the stay, else null. */
export function nightOf(stay: Pick<GuestStay, 'stage' | 'checkIn' | 'checkOut' | 'timeZone'>, now: Date): { current: number; total: number } | null {
  if (stay.stage !== 'in_stay') return null;
  const total = nightsBetween(stay.checkIn.date, stay.checkOut.date);
  if (total < 1) return null;
  const n = dayNumber(localDate(now, stay.timeZone)) - dayNumber(stay.checkIn.date) + 1;
  return { current: Math.min(Math.max(n, 1), total), total };
}

/** "11:00" + hours → "13:00" (null when it leaves the day). */
export function shiftTime(hhmm: string, hours: number): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]) + hours;
  if (h < 0 || h > 23) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}
