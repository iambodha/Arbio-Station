import type { Case, Subticket } from '../domain/case.js';
import type { CommandOf } from '../domain/commands.js';
import { type Actor, actorRefOf } from '../domain/common.js';
import type { TeamId } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { PayloadOf } from '../domain/events.js';
import { closeBlockers, isTerminal, needsGuestConfirmation } from '../domain/status.js';
import type { PendingHandover } from '../domain/tree.js';
import { err, ok, type Result } from '../shared/result.js';
import { iso } from '../shared/time.js';
import { encodeBlockReason, type SubticketBlocker, sameBlocker } from './blockers.js';
import type { HandlerContext } from './context.js';
import type { Draft } from './draft.js';
import { isStaff } from './policy.js';
import {
  consentBlockedActions,
  findSubticket,
  isWaitingExternally,
  pendingApprovals,
} from './queries.js';
import { sameData } from './same.js';
import { isOpenSubticket } from './tree.js';

type Subject = PayloadOf<'PolicyEvaluated'>['subject'];

const policy = (
  draft: Draft,
  subject: Subject,
  allowed: boolean,
  rule: string,
  reason: string,
): null => {
  draft.emit('PolicyEvaluated', {
    subject,
    actionType: null,
    actionId: null,
    allowed,
    rule,
    reason,
  });
  return null;
};

const isLeadOf = (actor: Actor, team: TeamId): boolean =>
  isStaff(actor) && actor.team === team && actor.roles.includes('lead');

// ---------------------------------------------------------------------------------------------
// Targets: ownership commands take ticketId = the stream's root ticket or one of its subtickets.

interface TicketTarget {
  readonly id: string;
  readonly kind: 'root' | 'subticket';
  readonly owningTeam: TeamId;
  readonly assignee: string | null;
  readonly pendingHandover: PendingHandover | null;
}

const resolveTicket = (c: Case, ticketId: string): Result<TicketTarget, DomainError> => {
  if (isTerminal(c.status)) return err(domainError('CASE_IS_TERMINAL', `Case is ${c.status}`));
  if (ticketId === c.id) {
    return ok({
      id: c.id,
      kind: 'root',
      owningTeam: c.owningTeam,
      assignee: c.assignee,
      pendingHandover: c.pendingHandover,
    });
  }
  const sub = findSubticket(c, ticketId);
  if (!sub) return err(domainError('UNKNOWN_TICKET', `No ticket ${ticketId} in ${c.id}`));
  if (!isOpenSubticket(sub)) {
    return err(domainError('SUBTICKET_NOT_OPEN', `Subticket ${ticketId} is ${sub.status}`));
  }
  return ok({
    id: sub.id,
    kind: 'subticket',
    owningTeam: sub.owningTeam,
    assignee: sub.assignee,
    pendingHandover: sub.pendingHandover,
  });
};

export const findOpenSubticket = (c: Case, subticketId: string): Result<Subticket, DomainError> => {
  const sub = findSubticket(c, subticketId);
  if (!sub) return err(domainError('UNKNOWN_SUBTICKET', `No subticket ${subticketId}`));
  if (!isOpenSubticket(sub)) {
    return err(domainError('SUBTICKET_NOT_OPEN', `Subticket ${subticketId} is ${sub.status}`));
  }
  return ok(sub);
};

// ---------------------------------------------------------------------------------------------
// Rollup helpers shared with the other handlers.

/** resolved_pending_guest_notice and nothing blocks any more → closed. */
export const autoClose = (draft: Draft): DomainError | null => {
  const c = draft.state;
  if (c.status !== 'resolved_pending_guest_notice' || closeBlockers(c).length > 0) return null;
  return draft.moveTo('closed', 'Fix confirmed, every guest told and every child closed');
};

/** A blocker resolved (consent granted, action done, subticket done …): blocked work reopens. */
export const releaseBlocked = (draft: Draft, blocker: SubticketBlocker, why: string): void => {
  for (const t of draft.state.subtickets) {
    if (t.status === 'blocked' && sameBlocker(t.blockedBy, blocker)) {
      draft.emit('SubticketStatusChanged', {
        subticketId: t.id,
        from: 'blocked',
        to: 'open',
        reason: why,
      });
    }
  }
};

// ---------------------------------------------------------------------------------------------
// Subticket lifecycle: open → in_progress → done; open/in_progress ⇄ blocked; any open → cancelled.

const mayWorkOn = (actor: Actor, sub: Subticket): boolean =>
  actor.source === 'system' || (isStaff(actor) && actor.team === sub.owningTeam);

export const startSubticket = (
  cmd: CommandOf<'StartSubticket'>,
  draft: Draft,
): DomainError | null => {
  const found = findOpenSubticket(draft.state, cmd.subticketId);
  if (!found.ok) return found.error;
  const sub = found.value;
  const actor = cmd.actor;
  if (!mayWorkOn(actor, sub)) {
    return policy(
      draft,
      'command',
      false,
      'only_owning_team_starts',
      `Only ${sub.owningTeam} may start this subticket`,
    );
  }
  if (sub.status !== 'in_progress') {
    draft.emit('SubticketStatusChanged', {
      subticketId: sub.id,
      from: sub.status,
      to: 'in_progress',
      reason: sub.status === 'blocked' ? 'Started again (unblocked)' : 'Started',
    });
  }
  // Starting unassigned work in your own team means you have it.
  if (isStaff(actor) && sub.assignee === null && sub.pendingHandover === null) {
    draft.emit('TicketClaimed', { ticketId: sub.id, assignee: actor.staffId, team: actor.team });
  }
  return null;
};

const blockerExists = (c: Case, b: SubticketBlocker, self: string): DomainError | null => {
  switch (b.kind) {
    case 'subticket':
      if (b.ref === self)
        return domainError('INVALID_TRANSITION', 'A subticket cannot block itself');
      return findSubticket(c, b.ref)
        ? null
        : domainError('UNKNOWN_SUBTICKET', `No subticket ${b.ref}`);
    case 'action':
      return c.actions.some((a) => a.id === b.ref)
        ? null
        : domainError('UNKNOWN_ACTION', `No action ${b.ref}`);
    case 'owner_consent':
      return c.ownerConsents.some((x) => x.id === b.ref)
        ? null
        : domainError('UNKNOWN_CONSENT', `No consent ${b.ref}`);
    case 'external_party':
      return null;
  }
};

export const blockSubticket = (
  cmd: CommandOf<'BlockSubticket'>,
  draft: Draft,
): DomainError | null => {
  const found = findOpenSubticket(draft.state, cmd.subticketId);
  if (!found.ok) return found.error;
  const sub = found.value;
  const missing = blockerExists(draft.state, cmd.blockedBy, sub.id);
  if (missing) return missing;
  if (!mayWorkOn(cmd.actor, sub)) {
    return policy(
      draft,
      'command',
      false,
      'only_owning_team_blocks',
      `Only ${sub.owningTeam} may block this subticket`,
    );
  }
  if (sub.status === 'blocked' && sameBlocker(sub.blockedBy, cmd.blockedBy)) return null;
  draft.emit('SubticketStatusChanged', {
    subticketId: sub.id,
    from: sub.status,
    to: 'blocked',
    reason: encodeBlockReason(cmd.blockedBy, cmd.reason),
  });
  return null;
};

export const completeSubticket = (
  cmd: CommandOf<'CompleteSubticket'>,
  draft: Draft,
): DomainError | null => {
  const found = findOpenSubticket(draft.state, cmd.subticketId);
  if (!found.ok) return found.error;
  const sub = found.value;
  if (sub.needsLead && !isLeadOf(cmd.actor, sub.owningTeam)) {
    return policy(
      draft,
      'complete_subticket',
      false,
      'needs_team_lead',
      `Only the ${sub.owningTeam} lead may complete this subticket`,
    );
  }
  if (sub.needsLead) {
    policy(draft, 'complete_subticket', true, 'team_lead_decides', cmd.outcome ?? 'Decided');
  }
  draft.emit('SubticketCompleted', { subticketId: sub.id, outcome: cmd.outcome ?? null });
  releaseBlocked(draft, { kind: 'subticket', ref: sub.id }, `Blocking subticket ${sub.id} is done`);
  return autoClose(draft);
};

export const cancelSubticket = (
  cmd: CommandOf<'CancelSubticket'>,
  draft: Draft,
): DomainError | null => {
  const found = findOpenSubticket(draft.state, cmd.subticketId);
  if (!found.ok) return found.error;
  draft.emit('SubticketCancelled', { subticketId: found.value.id, reason: cmd.reason });
  releaseBlocked(
    draft,
    { kind: 'subticket', ref: found.value.id },
    `Blocking subticket ${found.value.id} was cancelled`,
  );
  return autoClose(draft);
};

// ---------------------------------------------------------------------------------------------
// Ownership: claim, release, hand over (pending until accepted), accept, decline.

export const claimTicket = (cmd: CommandOf<'ClaimTicket'>, draft: Draft): DomainError | null => {
  const found = resolveTicket(draft.state, cmd.ticketId);
  if (!found.ok) return found.error;
  const t = found.value;
  const actor = cmd.actor;
  if (!isStaff(actor)) {
    return policy(draft, 'claim_ticket', false, 'only_staff_claim', 'Only staff claim tickets');
  }
  if (t.assignee === actor.staffId) return null;
  if (t.pendingHandover) {
    return policy(
      draft,
      'claim_ticket',
      false,
      'handover_pending',
      `A handover to ${t.pendingHandover.toTeam} is pending: accept or decline it first`,
    );
  }
  if (actor.team !== t.owningTeam) {
    return policy(
      draft,
      'claim_ticket',
      false,
      'only_owning_team_claims',
      `Only ${t.owningTeam} may claim this ticket (${actor.team} may ask for a handover)`,
    );
  }
  if (t.assignee !== null && !actor.roles.includes('lead')) {
    return policy(
      draft,
      'claim_ticket',
      false,
      'already_claimed',
      `${t.assignee} has it; only a ${t.owningTeam} lead may take it over`,
    );
  }
  policy(
    draft,
    'claim_ticket',
    true,
    t.assignee ? 'lead_takes_over' : 'owning_team_claims',
    t.assignee ? `Lead takes over from ${t.assignee}` : `Claimed by ${actor.staffId}`,
  );
  draft.emit('TicketClaimed', { ticketId: t.id, assignee: actor.staffId, team: actor.team });
  return null;
};

export const releaseTicket = (
  cmd: CommandOf<'ReleaseTicket'>,
  draft: Draft,
): DomainError | null => {
  const found = resolveTicket(draft.state, cmd.ticketId);
  if (!found.ok) return found.error;
  const t = found.value;
  if (t.assignee === null) return null;
  const actor = cmd.actor;
  const allowed =
    actor.source === 'system' ||
    (isStaff(actor) && (actor.staffId === t.assignee || isLeadOf(actor, t.owningTeam)));
  if (!allowed) {
    return policy(
      draft,
      'release_ticket',
      false,
      'only_assignee_or_lead_releases',
      `Only ${t.assignee} or a ${t.owningTeam} lead may release this ticket`,
    );
  }
  policy(draft, 'release_ticket', true, 'released', cmd.reason);
  draft.emit('TicketReleased', {
    ticketId: t.id,
    previousAssignee: t.assignee,
    reason: cmd.reason,
  });
  return null;
};

/** Shared by HandOverTicket and the system (tick fallback routing). */
export const requestHandover = (
  draft: Draft,
  ctx: Pick<HandlerContext, 'ids' | 'now' | 'config'>,
  input: {
    readonly ticketId: string;
    readonly toTeam: TeamId;
    readonly toAssignee: string | null;
    readonly reason: string;
    readonly actor: Actor;
    /** Set by tick so the routing fires once. */
    readonly timerKey?: string;
  },
): DomainError | null => {
  const found = resolveTicket(draft.state, input.ticketId);
  if (!found.ok) return found.error;
  const t = found.value;
  if (t.pendingHandover) {
    return domainError(
      'HANDOVER_ALREADY_PENDING',
      `Handover ${t.pendingHandover.id} to ${t.pendingHandover.toTeam} is still pending`,
    );
  }
  // Within the same team a handover moves the ticket from its assignee to another person, or
  // to "whoever takes the next shift" (no person named). Without an assignee nothing moves.
  const sameTeam = input.toTeam === t.owningTeam;
  if (sameTeam && (input.toAssignee === t.assignee || (!input.toAssignee && !t.assignee))) {
    return domainError(
      'VALIDATION_FAILED',
      `${t.owningTeam} already owns ${t.id}${t.assignee ? ` and ${t.assignee} holds it` : ''}: name another person or team`,
    );
  }
  const actor = input.actor;
  const allowed =
    actor.source === 'system' ||
    (isStaff(actor) && (actor.team === t.owningTeam || actor.staffId === t.assignee));
  if (!allowed) {
    return policy(
      draft,
      'hand_over',
      false,
      'only_owning_team_hands_over',
      `Only ${t.owningTeam} may hand this ticket over`,
    );
  }
  const member = input.toAssignee
    ? ctx.config.staff.find((s) => s.staffId === input.toAssignee)
    : undefined;
  if (member && member.team !== input.toTeam) {
    return policy(
      draft,
      'hand_over',
      false,
      'assignee_not_in_team',
      `${member.staffId} is in ${member.team}, not ${input.toTeam}`,
    );
  }
  const handover: PendingHandover = {
    id: ctx.ids.next('hnd'),
    fromTeam: t.owningTeam,
    fromAssignee: t.assignee,
    toTeam: input.toTeam,
    toAssignee: input.toAssignee,
    reason: input.reason,
    requestedAt: iso(ctx.now),
    requestedBy: actorRefOf(actor),
    escalatedAt: null,
  };
  policy(
    draft,
    'hand_over',
    true,
    'pending_until_accepted',
    `To ${input.toTeam}${input.toAssignee ? ` (${input.toAssignee})` : ''}: ${input.reason}`,
  );
  draft.emit(
    'HandoverRequested',
    { ticketId: t.id, handover },
    input.timerKey ? { timerKey: input.timerKey } : {},
  );
  return null;
};

export const handOverTicket = (
  cmd: CommandOf<'HandOverTicket'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null =>
  requestHandover(draft, ctx, {
    ticketId: cmd.ticketId,
    toTeam: cmd.toTeam,
    toAssignee: cmd.toAssignee ?? null,
    reason: cmd.reason,
    actor: cmd.actor,
  });

/** @deprecated HandOverTask now starts the same pending handover as HandOverTicket. */
export const handOverTask = (
  cmd: CommandOf<'HandOverTask'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const found = findOpenSubticket(draft.state, cmd.subticketId);
  if (!found.ok) return found.error;
  if (found.value.owningTeam === cmd.toTeam) return null;
  return requestHandover(draft, ctx, {
    ticketId: cmd.subticketId,
    toTeam: cmd.toTeam,
    toAssignee: null,
    reason: cmd.reason,
    actor: cmd.actor,
  });
};

const pendingOf = (draft: Draft, ticketId: string): Result<PendingHandover, DomainError> => {
  const found = resolveTicket(draft.state, ticketId);
  if (!found.ok) return found;
  const h = found.value.pendingHandover;
  return h
    ? ok(h)
    : err(domainError('NO_PENDING_HANDOVER', `No pending handover on ${found.value.id}`));
};

export const acceptHandover = (
  cmd: CommandOf<'AcceptHandover'>,
  draft: Draft,
): DomainError | null => {
  const pending = pendingOf(draft, cmd.ticketId);
  if (!pending.ok) return pending.error;
  const h = pending.value;
  const actor = cmd.actor;
  if (!isStaff(actor) || actor.team !== h.toTeam) {
    return policy(
      draft,
      'accept_handover',
      false,
      'only_receiving_team_accepts',
      `Only ${h.toTeam} may accept this handover`,
    );
  }
  if (h.toAssignee && actor.staffId !== h.toAssignee && !actor.roles.includes('lead')) {
    return policy(
      draft,
      'accept_handover',
      false,
      'only_named_person_or_lead_accepts',
      `Handed to ${h.toAssignee}: only they or a ${h.toTeam} lead may accept`,
    );
  }
  const assignee = h.toAssignee ?? actor.staffId;
  policy(draft, 'accept_handover', true, 'receiver_accepts', `${assignee} now owns it`);
  draft.emit('HandoverAccepted', {
    ticketId: cmd.ticketId,
    handoverId: h.id,
    owningTeam: h.toTeam,
    assignee,
  });
  return null;
};

export const declineHandover = (
  cmd: CommandOf<'DeclineHandover'>,
  draft: Draft,
): DomainError | null => {
  const pending = pendingOf(draft, cmd.ticketId);
  if (!pending.ok) return pending.error;
  const h = pending.value;
  const actor = cmd.actor;
  if (!isStaff(actor) || actor.team !== h.toTeam) {
    return policy(
      draft,
      'decline_handover',
      false,
      'only_receiving_team_declines',
      `Only ${h.toTeam} may decline this handover`,
    );
  }
  policy(draft, 'decline_handover', true, 'receiver_declines', cmd.reason);
  draft.emit('HandoverDeclined', {
    ticketId: cmd.ticketId,
    handoverId: h.id,
    reason: cmd.reason,
  });
  return null;
};

// ---------------------------------------------------------------------------------------------
// Tree across streams (orchestrated by CaseService; idempotent so syncs cannot loop).

export const attachToIncident = (
  cmd: CommandOf<'AttachToIncident'>,
  draft: Draft,
): DomainError | null => {
  const c = draft.state;
  if (isTerminal(c.status)) return domainError('CASE_IS_TERMINAL', `Case is ${c.status}`);
  if (c.ticketKind === 'incident' || c.childCaseIds.length > 0) {
    return domainError('MERGE_NOT_ALLOWED', 'An incident cannot become a child of another one');
  }
  if (cmd.incidentId === c.id) {
    return domainError('MERGE_NOT_ALLOWED', 'A case cannot be its own parent');
  }
  if (c.parentId === cmd.incidentId) return null;
  if (c.parentId !== null) {
    return domainError('MERGE_NOT_ALLOWED', `Already a child of ${c.parentId}`);
  }
  draft.emit('AttachedToIncident', { incidentId: cmd.incidentId });
  return null;
};

export const syncChildTicket = (
  cmd: CommandOf<'SyncChildTicket'>,
  draft: Draft,
): DomainError | null => {
  const c = draft.state;
  if (!c.childCaseIds.includes(cmd.child.id)) {
    return domainError('UNKNOWN_TICKET', `${cmd.child.id} is not a child of ${c.id}`);
  }
  const stored = c.childCases.find((x) => x.id === cmd.child.id);
  if (stored && sameData(stored, cmd.child)) return null;
  draft.emit('ChildTicketUpdated', { child: cmd.child });
  return autoClose(draft);
};

/**
 * Child side of the live tree: keep the parent's summary, and follow it. The incident's fix
 * confirms this child (by 'parent_incident'); the child closes once its own guest was told.
 * While the incident waits on an external party, so does the child.
 */
export const syncParentTicket = (
  cmd: CommandOf<'SyncParentTicket'>,
  draft: Draft,
): DomainError | null => {
  const p = cmd.parent;
  if (draft.state.parentId !== p.id) {
    return domainError('UNKNOWN_TICKET', `${p.id} is not the parent of ${draft.state.id}`);
  }
  const stored = draft.state.parent;
  if (stored && sameData(stored, p)) return null;
  draft.emit('ParentTicketUpdated', { parent: p });
  const s = () => draft.state;

  if (p.fixConfirmedAt === null && s().fix.confirmedBy === 'parent_incident') {
    if (s().status === 'resolved_pending_guest_notice' || s().status === 'closed') {
      draft.emit('CaseReopened', { reason: 'The building incident was reopened' });
      const moved = draft.moveTo('in_progress', 'The building incident was reopened');
      if (moved) return moved;
    }
  }
  if (isTerminal(s().status)) return null;

  if (p.fixConfirmedAt !== null && s().fix.confirmedAt === null && !needsGuestConfirmation(s())) {
    draft.emit('FixConfirmed', { by: 'parent_incident', reservationId: null });
    const moved = draft.moveTo('resolved_pending_guest_notice', 'The building incident is fixed');
    return moved ?? autoClose(draft);
  }
  const nothingToApprove =
    pendingApprovals(s()).length === 0 && consentBlockedActions(s()).length === 0;
  if (
    p.status === 'waiting_on_external' &&
    (s().status === 'open' || s().status === 'in_progress') &&
    nothingToApprove
  ) {
    return draft.moveTo('waiting_on_external', 'The building incident waits on an external party');
  }
  if (
    p.status !== 'waiting_on_external' &&
    s().status === 'waiting_on_external' &&
    !isWaitingExternally(s())
  ) {
    return draft.moveTo(
      'in_progress',
      'The building incident no longer waits on an external party',
    );
  }
  return null;
};
