import type { Action, Case, Subticket } from '../domain/case.js';
import { OPEN_SUBTICKET_STATUSES, TERMINAL_STATUSES, type TeamId } from '../domain/enums.js';
import { closeBlockers } from '../domain/status.js';
import type { ChildRef, NextActor, ParentSummary, PendingHandover } from '../domain/tree.js';
import { toLocal } from '../shared/time.js';
import {
  consentBlockedActions,
  consentForAction,
  firstResponseMet,
  pendingApprovals,
} from './queries.js';

/**
 * Ticket tree derivations (pure). Called by evolve after every event, so every root ticket and
 * every subticket always has exactly one nextActor. No wall-clock time: only the state.
 *
 * nextActor precedence for a root ticket (first rule that applies wins):
 *  1. terminal (closed / cancelled / merged) → owning team, "closed"
 *  2. pending handover → the receiver (the escalation target once tick escalated it)
 *  3. shift-end prompt for the current assignee → that person: hand over
 *  4. an action waits for approval → the approver (team; team lead → that team; FinOps + senior → FinOps)
 *  5. an approved action waits for owner consent → the owner (external party), chased by
 *     Property Management; once the PM lead decision task exists → that task's actor
 *  6. waiting_on_guest → the guest (reservation id)
 *  7. waiting_on_external → that external party (latest report; for a child case the parent
 *     incident's external party), chased by the team that owns the contact work
 *  8. fix_reported → Guest Communication confirms with the guest (incident: owning team confirms)
 *  9. resolved_pending_guest_notice → Guest Communication tells the guest; then the blocking
 *     child; then the owning team closes it
 * 10. a blocking child due earlier than the parent's own deadline (or the parent has none
 *     left) → that child's nextActor
 * 11. otherwise the assignee (person), else the owning team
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

/** Child case (its own stream) → the summary its parent incident keeps. */
export const childCaseRef = (c: Case): ChildRef => ({
  id: c.id,
  ticketKind: 'case',
  title: c.title,
  status: c.status,
  open: !TERMINAL_STATUSES.includes(c.status),
  priority: c.priority,
  owningTeam: c.owningTeam,
  assignee: c.assignee,
  dueAt: c.nextActor.dueAt ?? c.dueAt,
  nextActor: c.nextActor,
});

/** Incident → the summary each live child case keeps. */
export const parentSummaryOf = (c: Case): ParentSummary => ({
  id: c.id,
  status: c.status,
  waitingReason: c.waitingReason,
  expectedResolutionAt: c.expectedResolutionAt,
  expectedResolutionPrecision: c.expectedResolutionPrecision,
  fixConfirmedAt: c.fix.confirmedAt,
  nextActor: c.nextActor,
});

/** All children of a root ticket: its subtickets, then its child cases (other streams). */
export const deriveChildren = (c: Pick<Case, 'subtickets' | 'childCases'>): ChildRef[] => [
  ...c.subtickets.map(subticketRef),
  ...c.childCases,
];

const dueMs = (at: string | null): number =>
  at === null ? Number.POSITIVE_INFINITY : Date.parse(at);

/** The open child with the earliest due time; children without a due time come last. */
export const deriveBlockingChild = (children: readonly ChildRef[]): ChildRef | null => {
  const open = children.filter((ch) => ch.open);
  const sorted = [...open].sort((a, b) => dueMs(a.dueAt) - dueMs(b.dueAt));
  return sorted[0] ?? null;
};

/** Live child cases (not merged duplicates). */
export const hasLiveChildCases = (c: Pick<Case, 'childCases'>): boolean =>
  c.childCases.some((ch) => ch.ticketKind === 'case' && ch.status !== 'merged');

// ---------------------------------------------------------------------------------------------
// Escalation entries written by evolve (shift end, handover escalation). Machine-readable step.

const SHIFT_END_STEP = 'shift_end:';
const HANDOVER_ESCALATED_STEP = 'handover_escalated:';

/** `escalations[].step` for a shift-end prompt of one assignee. */
export const shiftEndStep = (assignee: string): string => `${SHIFT_END_STEP}${assignee}`;

export const isShiftEndStep = (step: string): boolean => step.startsWith(SHIFT_END_STEP);

/** `escalations[].step` for an escalated handover, naming who it went to. */
export const handoverEscalationStep = (to: Pick<NextActor, 'kind' | 'id'>): string =>
  `${HANDOVER_ESCALATED_STEP}${to.kind}:${to.id}`;

/** Old streams: the escalation target was only written into Case.escalations. */
const escalationTargetFromLog = (
  h: PendingHandover,
  c: Case | null,
): { readonly kind: NextActor['kind']; readonly id: string } | null => {
  const entry = c
    ? [...c.escalations]
        .reverse()
        .find((e) => e.ref === h.id && e.step.startsWith(HANDOVER_ESCALATED_STEP))
    : undefined;
  return entry ? parseEscalationTarget(entry.step) : null;
};

const parseEscalationTarget = (
  step: string,
): { readonly kind: NextActor['kind']; readonly id: string } | null => {
  const m = /^handover_escalated:(person|team|guest|external_party):(.+)$/.exec(step);
  return m?.[1] && m[2] ? { kind: m[1] as NextActor['kind'], id: m[2] } : null;
};

/** The open shift-end prompt of a ticket (root or subticket) for its current assignee. */
export const shiftPromptFor = (
  ticket: Pick<Case, 'shiftEndPrompt'> | Pick<Subticket, 'shiftEndPrompt'>,
  assignee: string,
): { readonly offDutyAt: string } | null =>
  ticket.shiftEndPrompt && ticket.shiftEndPrompt.assignee === assignee
    ? { offDutyAt: ticket.shiftEndPrompt.offDutyAt }
    : null;

// ---------------------------------------------------------------------------------------------

const PM_TEAMS: readonly TeamId[] = ['property_management_de', 'property_management_at'];
const isPm = (team: TeamId | null | undefined): team is TeamId =>
  team !== null && team !== undefined && PM_TEAMS.includes(team);

const localText = (at: string): string => {
  const l = toLocal(new Date(at), 'Europe/Berlin');
  return `${l.date} ${l.time}`;
};

const words = (s: string): string => s.replaceAll('_', ' ');

const person = (
  id: string,
  team: TeamId,
  reason: string,
  dueAt: string | null,
  ticketId: string,
): NextActor => ({ kind: 'person', id, team, reason, dueAt, ticketId });

const team = (t: TeamId, reason: string, dueAt: string | null, ticketId: string): NextActor => ({
  kind: 'team',
  id: t,
  team: t,
  reason,
  dueAt,
  ticketId,
});

/** The owner of the work: the assignee when one is set, else the owning team. */
const ownerOf = (
  t: { readonly owningTeam: TeamId; readonly assignee: string | null },
  reason: string,
  dueAt: string | null,
  ticketId: string,
): NextActor =>
  t.assignee
    ? person(t.assignee, t.owningTeam, reason, dueAt, ticketId)
    : team(t.owningTeam, reason, dueAt, ticketId);

/** Acting team `t` on this ticket: the assignee if they belong to it, else the team. */
const actingTeam = (
  c: { readonly owningTeam: TeamId; readonly assignee: string | null },
  t: TeamId,
  reason: string,
  dueAt: string | null,
  ticketId: string,
): NextActor =>
  c.assignee && c.owningTeam === t
    ? person(c.assignee, t, reason, dueAt, ticketId)
    : team(t, reason, dueAt, ticketId);

const handoverActor = (h: PendingHandover, c: Case | null, ticketId: string): NextActor => {
  if (h.escalatedAt) {
    const target = h.escalatedTo ?? escalationTargetFromLog(h, c);
    if (target) {
      return {
        kind: target.kind,
        id: target.id,
        team: h.toTeam,
        reason: `Handover from ${words(h.fromTeam)} waits since ${localText(h.requestedAt)}: accept it or ask someone in ${words(h.toTeam)} to accept it`,
        dueAt: null,
        ticketId,
      };
    }
  }
  const reason = `Accept or decline the handover from ${words(h.fromTeam)}: ${h.reason}`;
  return h.toAssignee
    ? person(h.toAssignee, h.toTeam, reason, null, ticketId)
    : team(h.toTeam, reason, null, ticketId);
};

const shiftEndActor = (
  assignee: string,
  owningTeam: TeamId,
  offDutyAt: string,
  ticketId: string,
): NextActor =>
  person(
    assignee,
    owningTeam,
    `Shift ends ${localText(offDutyAt)}: hand this over to the next shift`,
    offDutyAt,
    ticketId,
  );

/** Property Management team that talks to the owner for this ticket. */
const chasingPmTeam = (c: Case, action: Action | null): TeamId => {
  const fromApprover =
    action &&
    (action.requiredApprover.kind === 'team' || action.requiredApprover.kind === 'team_lead')
      ? action.requiredApprover.team
      : null;
  return (
    [
      fromApprover,
      c.owningTeam,
      ...c.subtickets.map((t) => t.owningTeam),
      ...(action?.approvals.map((a) => a.team) ?? []),
    ].find(isPm) ?? 'property_management_de'
  );
};

const approverActor = (c: Case, action: Action): NextActor => {
  const what = words(action.type);
  const a = action.requiredApprover;
  switch (a.kind) {
    case 'none':
      return ownerOf(c, `Decide on ${what}`, null, c.id);
    case 'team':
      return actingTeam(c, a.team, `Approve or reject ${what} (${action.tier})`, null, c.id);
    case 'team_lead':
      return team(a.team, `The ${words(a.team)} lead must approve or reject ${what}`, null, c.id);
    case 'finops_and_senior': {
      const finopsDone = action.approvals.some((x) => x.covers === 'finops');
      return team(
        'finops',
        finopsDone
          ? `A senior must add the second approval for ${what}`
          : `FinOps must approve ${what} (then a senior)`,
        null,
        c.id,
      );
    }
  }
};

const consentActor = (c: Case, action: Action): NextActor => {
  const leadTask = c.subtickets.find(
    (t) => t.kind === 'pm_lead_decision' && t.needsLead && isOpenSubticket(t),
  );
  if (leadTask) return leadTask.nextActor;
  const pm = chasingPmTeam(c, action);
  const consent = consentForAction(c, action);
  if (!consent || consent.status === 'declined') {
    return team(pm, `Ask the owner for written consent to ${words(action.type)}`, null, c.id);
  }
  const away = consent.ownerUnavailableUntil
    ? ` The owner is away until ${localText(consent.ownerUnavailableUntil)}.`
    : '';
  return {
    kind: 'external_party',
    id: 'owner',
    team: pm,
    reason: `Waiting for the owner's written consent to ${words(action.type)}; ${words(pm)} chases.${away}`,
    dueAt: null,
    ticketId: c.id,
  };
};

const guestActor = (c: Case): NextActor => {
  const asked = [...c.guestNotices]
    .reverse()
    .find((n) => n.kind === 'question' || n.kind === 'offer')?.reservationId;
  const reporter = c.affectedReservations.find((r) => r.relation === 'reporter')?.reservationId;
  const reservationId = asked ?? reporter ?? c.affectedReservations[0]?.reservationId;
  const chaser = c.guestOwnerTeam ?? c.owningTeam;
  if (!reservationId) return team(chaser, 'Waiting for an answer', null, c.id);
  return {
    kind: 'guest',
    id: reservationId,
    team: chaser,
    reason: "Waiting for the guest's answer",
    dueAt: null,
    ticketId: c.id,
  };
};

const PARTY_BY_REASON: Readonly<Record<string, string>> = {
  building_management: 'building management',
  technician_visit: 'technician',
  spare_part: 'supplier',
  cleaning: 'cleaning partner',
  owner: 'owner',
  replacement_unit: 'replacement unit',
  calendar: 'booking platform',
};

const externalActor = (c: Case): NextActor => {
  const report = c.externalReports.at(-1);
  if (report) {
    const chaser =
      c.subtickets.find((t) => isOpenSubticket(t) && t.externalParty?.kind === report.party.kind)
        ?.owningTeam ?? c.owningTeam;
    const eta = c.expectedResolutionAt ? ` (expected ${localText(c.expectedResolutionAt)})` : '';
    return {
      kind: 'external_party',
      id: report.party.name,
      team: chaser,
      reason: `Waiting for ${report.party.name}${eta}; ${words(chaser)} chases`,
      dueAt: c.expectedResolutionAt,
      ticketId: c.id,
    };
  }
  // Only when the incident itself waits externally: its nextActor then never comes from a child.
  if (c.parent?.status === 'waiting_on_external' && c.parent.nextActor?.kind === 'external_party') {
    return {
      ...c.parent.nextActor,
      reason: `The building incident waits on ${c.parent.nextActor.id}`,
      ticketId: c.parent.id,
    };
  }
  const party = c.waitingReason ? PARTY_BY_REASON[c.waitingReason] : undefined;
  if (party) {
    return {
      kind: 'external_party',
      id: party,
      team: c.owningTeam,
      reason: `Waiting for the ${party}`,
      dueAt: c.expectedResolutionAt,
      ticketId: c.id,
    };
  }
  return ownerOf(c, 'Chase the external party', c.expectedResolutionAt, c.id);
};

const childWins = (child: ChildRef, ownDeadline: string | null): boolean =>
  ownDeadline === null || dueMs(child.dueAt) < dueMs(ownDeadline);

const blockingChildActor = (c: Case): NextActor | null => {
  const child = c.blockingChild;
  return child?.nextActor ?? null;
};

/** Who must act next on a subticket. `c` is its parent (for escalations, actions, blockers). */
export const deriveSubticketNextActor = (t: Subticket, c?: Case | null): NextActor => {
  const parent = c ?? null;
  if (t.status === 'done') return team(t.owningTeam, 'Done', null, t.id);
  if (t.status === 'cancelled') return team(t.owningTeam, 'Cancelled', null, t.id);
  if (t.pendingHandover) return handoverActor(t.pendingHandover, parent, t.id);
  const prompt = t.assignee ? shiftPromptFor(t, t.assignee) : null;
  if (prompt && t.assignee) return shiftEndActor(t.assignee, t.owningTeam, prompt.offDutyAt, t.id);
  if (t.status === 'blocked' && t.blockedBy) {
    const b = t.blockedBy;
    switch (b.kind) {
      case 'owner_consent':
        return {
          kind: 'external_party',
          id: 'owner',
          team: isPm(t.owningTeam)
            ? t.owningTeam
            : parent
              ? chasingPmTeam(parent, null)
              : t.owningTeam,
          reason: `Blocked: waiting for the owner's written consent (${b.ref})`,
          dueAt: t.dueAt,
          ticketId: t.id,
        };
      case 'external_party':
        return {
          kind: 'external_party',
          id: b.ref,
          team: t.owningTeam,
          reason: `Blocked: waiting for ${b.ref}`,
          dueAt: t.dueAt,
          ticketId: t.id,
        };
      case 'subticket': {
        const other = parent?.subtickets.find((x) => x.id === b.ref);
        if (other && isOpenSubticket(other)) {
          return ownerOf(
            other,
            `Blocks ${t.description}: ${other.description}`,
            other.dueAt,
            other.id,
          );
        }
        break;
      }
      case 'action': {
        const action = parent?.actions.find((a) => a.id === b.ref);
        if (parent && action?.state === 'proposed') {
          return { ...approverActor(parent, action), ticketId: t.id, dueAt: t.dueAt };
        }
        break;
      }
    }
  }
  const reason = t.needsLead
    ? `Only the ${words(t.owningTeam)} lead may decide: ${t.description}`
    : t.description;
  return ownerOf(t, reason, t.dueAt, t.id);
};

const terminalReason = (c: Case): string => {
  switch (c.status) {
    case 'cancelled':
      return 'Cancelled';
    case 'merged':
      return `Merged into ${c.parentId ?? 'another ticket'}`;
    default:
      return 'Closed';
  }
};

/** Who must act next on a root ticket (incident or case) or its tree. */
export const deriveNextActor = (c: Case): NextActor => {
  if (TERMINAL_STATUSES.includes(c.status)) {
    return team(c.owningTeam, terminalReason(c), null, c.id);
  }
  if (c.pendingHandover) return handoverActor(c.pendingHandover, c, c.id);
  const prompt = c.assignee ? shiftPromptFor(c, c.assignee) : null;
  if (prompt && c.assignee) return shiftEndActor(c.assignee, c.owningTeam, prompt.offDutyAt, c.id);

  const approval = pendingApprovals(c)[0];
  if (approval) return approverActor(c, approval);
  const blocked = consentBlockedActions(c)[0];
  if (blocked) return consentActor(c, blocked);

  const guestTeam = c.guestOwnerTeam ?? c.owningTeam;
  switch (c.status) {
    case 'waiting_on_guest':
      return guestActor(c);
    case 'waiting_on_external':
      return externalActor(c);
    case 'fix_reported':
      return c.ticketKind === 'incident'
        ? ownerOf(c, 'Confirm the reported fix', null, c.id)
        : actingTeam(c, guestTeam, 'Confirm with the guest that it works again', null, c.id);
    case 'resolved_pending_guest_notice': {
      const untold = closeBlockers(c)
        .filter((b) => b.startsWith('guest_not_told:'))
        .map((b) => b.slice('guest_not_told:'.length));
      if (untold[0]) {
        return actingTeam(c, guestTeam, `Tell the guest it is fixed (${untold[0]})`, null, c.id);
      }
      return blockingChildActor(c) ?? ownerOf(c, 'Close the ticket', null, c.id);
    }
    default:
      break;
  }

  const ownDeadline = firstResponseMet(c) ? null : c.dueAt;
  const child = c.blockingChild;
  if (child?.nextActor && childWins(child, ownDeadline)) return child.nextActor;
  const reason =
    c.status === 'open'
      ? c.origin.kind === 'guest_case'
        ? 'Pick up the case and answer the guest'
        : `Pick up: ${c.title}`
      : c.title;
  return ownerOf(c, reason, c.dueAt, c.id);
};
