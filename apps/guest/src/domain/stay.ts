import type { RawReservation } from './data';
import { resolveUnit } from './resolveUnit';
import type { Lifecycle } from './types';

/** Local calendar date and time of `at` in `timeZone`. */
function local(at: Date, timeZone: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const zoneOf = (r: RawReservation) => resolveUnit(r.unitResourceId).timeZone;

export function lifecycleOf(r: RawReservation, at: Date): Lifecycle {
  const l = local(at, zoneOf(r));
  const stamp = `${l.date} ${l.time}`;
  if (stamp < `${r.arrivalDate} ${r.checkInTime}`) return 'pre_arrival';
  if (stamp >= `${r.departureDate} ${r.checkOutTime}`) return 'post_checkout';
  return 'during_stay';
}

export function nightOf(r: RawReservation, at: Date, timeZone: string): { current: number; total: number } | null {
  if (lifecycleOf(r, at) !== 'during_stay') return null;
  return { current: days(r.arrivalDate, local(at, timeZone).date) + 1, total: days(r.arrivalDate, r.departureDate) };
}
