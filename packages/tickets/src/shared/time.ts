/**
 * Time helpers. The core never reads the host clock: a Clock is injected everywhere.
 * Wall-clock maths (opening hours, check-out times) runs in the unit's time zone via Intl,
 * so results do not depend on the TZ of the machine running the code.
 */

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** A clock that only moves when told to. Used by tests and the situation replay harness. */
export class SimulatedClock implements Clock {
  #now: number;

  constructor(start: Date | string) {
    this.#now = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.#now);
  }

  set(at: Date | string): void {
    const next = new Date(at).getTime();
    if (next < this.#now) {
      throw new Error(`SimulatedClock cannot go backwards (${new Date(next).toISOString()})`);
    }
    this.#now = next;
  }

  advanceMinutes(minutes: number): void {
    this.#now += minutes * MINUTE_MS;
  }
}

export type TimeZone = 'Europe/Berlin' | 'Europe/Vienna';

/** ISO weekday: Monday = 1 ... Sunday = 7. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const MINUTE_MS = 60_000;

const WEEKDAY_BY_SHORT_NAME: Readonly<Record<string, Weekday>> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export interface LocalDateTime {
  /** YYYY-MM-DD */
  readonly date: string;
  /** HH:MM, 24h */
  readonly time: string;
  readonly weekday: Weekday;
  readonly minutesOfDay: number;
}

const formatters = new Map<TimeZone, Intl.DateTimeFormat>();

const formatterFor = (tz: TimeZone): Intl.DateTimeFormat => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
};

const LOCAL_PARTS_CACHE_SIZE = 50_000;
const localPartsCache = new Map<string, Readonly<Record<string, string>>>();

const localParts = (at: Date, tz: TimeZone): Readonly<Record<string, string>> => {
  const key = `${tz}|${at.getTime()}`;
  const cached = localPartsCache.get(key);
  if (cached) return cached;
  const parts: Record<string, string> = {};
  for (const p of formatterFor(tz).formatToParts(at)) parts[p.type] = p.value;
  if (localPartsCache.size >= LOCAL_PARTS_CACHE_SIZE) localPartsCache.clear();
  localPartsCache.set(key, parts);
  return parts;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

export const toLocal = (at: Date, tz: TimeZone): LocalDateTime => {
  const p = localParts(at, tz);
  const hour = Number(p.hour) % 24;
  const minute = Number(p.minute);
  const weekday = WEEKDAY_BY_SHORT_NAME[p.weekday ?? ''];
  if (weekday === undefined) throw new Error(`Cannot read weekday for ${at.toISOString()}`);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
    weekday,
    minutesOfDay: hour * 60 + minute,
  };
};

/** Offset of the zone at an instant, in minutes (local minus UTC). */
const offsetMinutes = (at: Date, tz: TimeZone): number => {
  const p = localParts(at, tz);
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour) % 24,
    Number(p.minute),
    Number(p.second),
  );
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / MINUTE_MS);
};

/** Converts a local wall-clock time ("2026-11-28", "11:00") in a zone to an instant. */
export const fromLocal = (date: string, time: string, tz: TimeZone): Date => {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  if (
    y === undefined ||
    m === undefined ||
    d === undefined ||
    hh === undefined ||
    mm === undefined
  ) {
    throw new Error(`Invalid local date/time ${date} ${time}`);
  }
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = offsetMinutes(new Date(guess), tz);
  let ts = guess - first * MINUTE_MS;
  const second = offsetMinutes(new Date(ts), tz);
  if (second !== first) ts = guess - second * MINUTE_MS;
  return new Date(ts);
};

export const addMinutes = (at: Date, minutes: number): Date =>
  new Date(at.getTime() + minutes * MINUTE_MS);

export const minutesBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / MINUTE_MS);

/** Adds whole days to a YYYY-MM-DD date. */
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  const base = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return base.toISOString().slice(0, 10);
};

export const weekdayOfDate = (date: string): Weekday => {
  const [y, m, d] = date.split('-').map(Number);
  const js = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
  return (js === 0 ? 7 : js) as Weekday;
};

export const parseHm = (hm: string): number => {
  const [h, m] = hm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export const formatHm = (minutesOfDay: number): string =>
  `${pad2(Math.floor(minutesOfDay / 60) % 24)}:${pad2(minutesOfDay % 60)}`;

export const iso = (at: Date): string => at.toISOString();

export const floorTo = (at: Date, stepMinutes: number): Date => {
  const step = stepMinutes * MINUTE_MS;
  return new Date(Math.floor(at.getTime() / step) * step);
};

export const ceilTo = (at: Date, stepMinutes: number): Date => {
  const step = stepMinutes * MINUTE_MS;
  return new Date(Math.ceil(at.getTime() / step) * step);
};

export const maxDate = (a: Date, b: Date): Date => (a.getTime() >= b.getTime() ? a : b);
export const minDate = (a: Date, b: Date): Date => (a.getTime() <= b.getTime() ? a : b);
