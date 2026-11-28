import type { GuestStayView } from '../../domain/types';

/** Calendar days ('YYYY-MM-DD') from today in the unit's zone up to and including departure. */
export function stayDays(stay: GuestStayView, at: Date): string[] {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: stay.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const out: string[] = [];
  for (let d = Date.parse(today); d <= Date.parse(stay.departure); d += 86_400_000) out.push(new Date(d).toISOString().slice(0, 10));
  return out;
}
