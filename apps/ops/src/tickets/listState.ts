import type { TicketRow } from '@arbio-station/api-client';
import type { CaseStatus } from '@arbio-station/tickets';
import { type ListQuery, WAITING } from './query';

const TERMINAL: readonly CaseStatus[] = ['closed', 'cancelled', 'merged'];

/**
 * After refetching one row: does it still belong on this sheet? The server is the judge on the
 * next full load; this only stops a just-closed or just-reassigned row from lingering.
 */
export function stillMatches(row: TicketRow, q: ListQuery, me: { staffId: string; team: string }): boolean {
  if (!q.includeClosed && TERMINAL.includes(row.status) && !q.status.includes(row.status)) return false;
  if (q.status.length && !q.status.includes(row.status)) return false;
  if (q.priority.length && !q.priority.includes(row.priority)) return false;
  if (q.team.length && (!row.owningTeam || !q.team.includes(row.owningTeam))) return false;
  if (q.assignee.length && !q.assignee.includes(row.assignee?.staffId ?? 'unassigned')) return false;
  if (q.buildingId && row.buildingId !== q.buildingId) return false;
  switch (q.view) {
    case 'mine':
      return row.assignee?.staffId === me.staffId;
    // needs_you / on_it share the rows of `all` (filtered on screen), so they never drop a row.
    case 'waiting':
      return WAITING.includes(row.status);
    case 'my_team':
      return row.owningTeam === me.team;
    case 'urgent':
      return row.priority === 'urgent';
    case 'waiting_on_guest':
      return row.status === 'waiting_on_guest' || row.nextActor?.kind === 'guest';
    case 'overdue':
      return row.overdue;
    default:
      return true;
  }
}

/** "Needs me": a decision waits on the ticket, or it is assigned to me. */
export const needsMe = (row: TicketRow, staffId: string, decisionTickets: ReadonlySet<string> = new Set()): boolean =>
  row.pendingDecisions > 0 || decisionTickets.has(row.ticketId) || row.assignee?.staffId === staffId;

/** Replace one row in place (keeps the order the operator is looking at). */
export function replaceRow(rows: readonly TicketRow[], next: TicketRow): TicketRow[] {
  return rows.map((r) => (r.ticketId === next.ticketId ? next : r));
}

export const removeRow = (rows: readonly TicketRow[], ticketId: string): TicketRow[] => rows.filter((r) => r.ticketId !== ticketId);

/**
 * A fresh first page replaces the top of the sheet; rows the operator already paged in below it
 * stay (minus any that moved into the first page).
 */
export function mergeFirstPage(previous: readonly TicketRow[], previousFirstPageSize: number, firstPage: readonly TicketRow[]): TicketRow[] {
  const top = new Set(firstPage.map((r) => r.ticketId));
  const rest = previous.slice(previousFirstPageSize).filter((r) => !top.has(r.ticketId));
  return [...firstPage, ...rest];
}
