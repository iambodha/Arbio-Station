import { NEVER_EXECUTABLE_ACTIONS } from '../config/actions.js';
import type { Case } from './case.js';
import { type CaseStatus, OPEN_SUBTICKET_STATUSES, TERMINAL_STATUSES } from './enums.js';

/**
 * The case state machine. Anything not listed is an INVALID_TRANSITION.
 * Extra guards (closing, confirming a fix) live in closeBlockers() below.
 */
export const STATUS_TRANSITIONS: Readonly<Record<CaseStatus, readonly CaseStatus[]>> = {
  open: [
    'in_progress',
    'awaiting_approval',
    'waiting_on_guest',
    'waiting_on_external',
    'fix_reported',
    'resolved_pending_guest_notice',
    'cancelled',
    'merged',
  ],
  in_progress: [
    'awaiting_approval',
    'waiting_on_guest',
    'waiting_on_external',
    'fix_reported',
    'resolved_pending_guest_notice',
    'cancelled',
    'merged',
  ],
  awaiting_approval: [
    'in_progress',
    'waiting_on_guest',
    'waiting_on_external',
    'fix_reported',
    'resolved_pending_guest_notice',
    'cancelled',
    'merged',
  ],
  waiting_on_guest: [
    'in_progress',
    'awaiting_approval',
    'waiting_on_external',
    'fix_reported',
    'resolved_pending_guest_notice',
    'cancelled',
    'merged',
  ],
  waiting_on_external: [
    'in_progress',
    'awaiting_approval',
    'waiting_on_guest',
    'fix_reported',
    'resolved_pending_guest_notice',
    'cancelled',
    'merged',
  ],
  fix_reported: [
    'in_progress',
    'awaiting_approval',
    'waiting_on_guest',
    'waiting_on_external',
    'resolved_pending_guest_notice',
    'cancelled',
  ],
  resolved_pending_guest_notice: ['closed', 'in_progress'],
  closed: ['in_progress'],
  cancelled: [],
  merged: [],
};

export const canTransition = (from: CaseStatus, to: CaseStatus): boolean =>
  STATUS_TRANSITIONS[from].includes(to);

export const isTerminal = (status: CaseStatus): boolean => TERMINAL_STATUSES.includes(status);

/** Is this a move to another flat? Then only the guest can confirm it (HOW_WE_WORK §10.7). */
export const needsGuestConfirmation = (c: Case): boolean =>
  c.category === 'relocation' ||
  c.actions.some((a) => a.type === 'relocate_guest' && a.state === 'executed');

/**
 * Guests who must be told before the case may close: everyone who reported it and
 * everyone we have already told something on this case. An incident with live child cases
 * delegates this to them: each guest is told on their own child case, and the incident
 * cannot close while a child case is open (open_child_cases).
 */
export const guestsWhoMustBeTold = (c: Case): readonly string[] => {
  const liveChildren = c.childCases.some(
    (ch) => ch.ticketKind === 'case' && ch.status !== 'merged',
  );
  if (c.ticketKind === 'incident' && liveChildren) return [];
  const told = new Set(c.guestNotices.map((n) => n.reservationId));
  return c.affectedReservations
    .filter((r) => r.relation === 'reporter' || told.has(r.reservationId))
    .map((r) => r.reservationId);
};

/** Why a case may not close yet. Empty means it may. HOW_WE_WORK: fix confirmed AND guest told. */
export const closeBlockers = (c: Case): readonly string[] => {
  const blockers: string[] = [];
  const confirmedAt = c.fix.confirmedAt;
  if (!confirmedAt) blockers.push('fix_not_confirmed');
  if (needsGuestConfirmation(c) && c.fix.confirmedBy !== 'guest') {
    blockers.push('guest_has_not_confirmed_the_move');
  }
  for (const reservationId of guestsWhoMustBeTold(c)) {
    const told = c.guestNotices.some(
      (n) =>
        n.reservationId === reservationId &&
        n.kind === 'resolution' &&
        confirmedAt !== null &&
        new Date(n.at).getTime() >= new Date(confirmedAt).getTime(),
    );
    if (!told) blockers.push(`guest_not_told:${reservationId}`);
  }
  // Rollup: a parent cannot close while a child (subticket or child case) is open.
  if (c.subtickets.some((t) => OPEN_SUBTICKET_STATUSES.includes(t.status))) {
    blockers.push('open_subtickets');
  }
  if (c.childCases.some((ch) => ch.open)) blockers.push('open_child_cases');
  if (
    c.actions.some(
      (a) =>
        (a.state === 'proposed' || a.state === 'approved') &&
        !NEVER_EXECUTABLE_ACTIONS.includes(a.type),
    )
  ) {
    blockers.push('pending_actions');
  }
  return blockers;
};
