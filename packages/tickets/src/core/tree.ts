import type { Case, Subticket } from '../domain/case.js';
import { OPEN_SUBTICKET_STATUSES } from '../domain/enums.js';
import type { ChildRef, NextActor } from '../domain/tree.js';

/**
 * Ticket tree derivations (pure). Step 0 ships simple versions so every field is populated;
 * lane A owns this file and refines nextActor (pending approvals, owner consent, guest,
 * external parties, blockingChild …).
 */

export const isOpenSubticket = (t: Pick<Subticket, 'status'>): boolean =>
  OPEN_SUBTICKET_STATUSES.includes(t.status);

/** Subticket → child summary. */
export const subticketRef = (t: Subticket): ChildRef => ({
  id: t.id,
  ticketKind: 'subticket',
  title: t.description,
  status: t.status,
  open: isOpenSubticket(t),
  priority: t.priority,
  owningTeam: t.owningTeam,
  assignee: t.assignee,
  dueAt: t.dueAt,
  nextActor: t.nextActor,
});

/** All children of a root ticket: its subtickets, then its child cases (other streams). */
export const deriveChildren = (c: Pick<Case, 'subtickets' | 'childCases'>): ChildRef[] => [
  ...c.subtickets.map(subticketRef),
  ...c.childCases,
];

/** The open child with the earliest due time; children without a due time come last. */
export const deriveBlockingChild = (children: readonly ChildRef[]): ChildRef | null => {
  const open = children.filter((ch) => ch.open);
  const sorted = [...open].sort((a, b) => {
    if (a.dueAt === b.dueAt) return 0;
    if (a.dueAt === null) return 1;
    if (b.dueAt === null) return -1;
    return new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
  });
  return sorted[0] ?? null;
};

/** Step-0 next actor for a subticket: pending handover → receiver, else assignee, else team. */
export const deriveSubticketNextActor = (t: Subticket): NextActor => {
  if (t.pendingHandover) {
    const h = t.pendingHandover;
    return h.toAssignee
      ? {
          kind: 'person',
          id: h.toAssignee,
          team: h.toTeam,
          reason: 'Accept or decline the handover',
          dueAt: null,
          ticketId: t.id,
        }
      : {
          kind: 'team',
          id: h.toTeam,
          team: h.toTeam,
          reason: 'Accept or decline the handover',
          dueAt: null,
          ticketId: t.id,
        };
  }
  if (t.assignee) {
    return {
      kind: 'person',
      id: t.assignee,
      team: t.owningTeam,
      reason: t.description,
      dueAt: t.dueAt,
      ticketId: t.id,
    };
  }
  return {
    kind: 'team',
    id: t.owningTeam,
    team: t.owningTeam,
    reason: t.description,
    dueAt: t.dueAt,
    ticketId: t.id,
  };
};

/** Step-0 next actor for a root ticket. Lane A replaces this with the full rules. */
export const deriveNextActor = (c: Case): NextActor => {
  if (c.pendingHandover) {
    const h = c.pendingHandover;
    return h.toAssignee
      ? {
          kind: 'person',
          id: h.toAssignee,
          team: h.toTeam,
          reason: 'Accept or decline the handover',
          dueAt: null,
          ticketId: c.id,
        }
      : {
          kind: 'team',
          id: h.toTeam,
          team: h.toTeam,
          reason: 'Accept or decline the handover',
          dueAt: null,
          ticketId: c.id,
        };
  }
  if (c.assignee) {
    return {
      kind: 'person',
      id: c.assignee,
      team: c.owningTeam,
      reason: c.title,
      dueAt: c.dueAt,
      ticketId: c.id,
    };
  }
  return {
    kind: 'team',
    id: c.owningTeam,
    team: c.owningTeam,
    reason: c.title,
    dueAt: c.dueAt,
    ticketId: c.id,
  };
};
