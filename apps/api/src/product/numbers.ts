import type { Case } from '@arbio-station/tickets';

/** The first ticket number; numbers read like "C-1001". */
export const FIRST_TICKET_NUMBER = 1001;

const cache = new WeakMap<readonly Case[], ReadonlyMap<string, number>>();

/**
 * Human ticket numbers (#1001, #1002, …) in creation order. Tickets are never deleted (closed,
 * cancelled and merged ones stay in the store), so a ticket keeps its number for good.
 */
export const ticketNumbers = (tickets: readonly Case[]): ReadonlyMap<string, number> => {
  const hit = cache.get(tickets);
  if (hit) return hit;
  const sorted = [...tickets].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
  );
  const out = new Map(sorted.map((c, i) => [c.id, FIRST_TICKET_NUMBER + i]));
  cache.set(tickets, out);
  return out;
};

/** "C-1042", "#1042", "1042" or "ARB-1042" → 1042; anything else → null. */
export const parseTicketNumber = (q: string): number | null => {
  const m = /^\s*(?:#|c-?|arb-?)?(\d{3,7})\s*$/i.exec(q);
  return m?.[1] ? Number(m[1]) : null;
};
