import { CODE_RELEASE_ACTIONS } from '../config/actions.js';
import type { Action, Case } from '../domain/case.js';
import type { CommandOf } from '../domain/commands.js';
import { type Actor, actorIdOf, approverLabel } from '../domain/common.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { isTerminal } from '../domain/status.js';
import { iso, minutesBetween } from '../shared/time.js';
import type { HandlerContext } from './context.js';
import { releaseBlocked } from './decide-tree.js';
import type { Draft } from './draft.js';
import {
  approvalCoverage,
  approverForAmount,
  compensationLimitOf,
  finopsAndSeniorComplete,
  isAutomation,
  isStaff,
  resolveActionPolicy,
} from './policy.js';
import {
  consentBlockedActions,
  consentForAction,
  findAction,
  findConsent,
  isConsentSatisfied,
  isWaitingExternally,
  pendingApprovals,
} from './queries.js';

const PM_TEAMS = new Set(['property_management_de', 'property_management_at']);

type ActionSubject =
  | 'propose_action'
  | 'approve_action'
  | 'reject_action'
  | 'execute_action'
  | 'request_owner_consent'
  | 'record_owner_reply'
  | 'override_owner_consent';

/** Records a policy denial as an event. Denials are facts in the audit log, not errors. */
const deny = (
  draft: Draft,
  subject: ActionSubject,
  action: Pick<Action, 'id' | 'type'> | null,
  rule: string,
  reason: string,
  actionType: Action['type'] | null = null,
): null => {
  draft.emit('PolicyEvaluated', {
    subject,
    actionType: action?.type ?? actionType,
    actionId: action?.id ?? null,
    allowed: false,
    rule,
    reason,
  });
  return null;
};

const allow = (
  draft: Draft,
  subject: ActionSubject,
  action: Pick<Action, 'id' | 'type'> | null,
  rule: string,
  reason: string,
): void => {
  draft.emit('PolicyEvaluated', {
    subject,
    actionType: action?.type ?? null,
    actionId: action?.id ?? null,
    allowed: true,
    rule,
    reason,
  });
};

/** Where a case goes when nothing waits for approval any more. */
const resumeStatus = (c: Case) => (isWaitingExternally(c) ? 'waiting_on_external' : 'in_progress');

/** Keeps the status in line with pending approvals and consent-blocked actions. */
export const syncApprovalStatus = (draft: Draft): DomainError | null => {
  const c = draft.state;
  if (
    isTerminal(c.status) ||
    c.status === 'fix_reported' ||
    c.status === 'resolved_pending_guest_notice'
  ) {
    return null;
  }
  const waiting = pendingApprovals(c).length > 0 || consentBlockedActions(c).length > 0;
  if (waiting && c.status !== 'awaiting_approval') {
    return draft.moveTo('awaiting_approval', 'An action waits for approval or owner consent');
  }
  if (!waiting && c.status === 'awaiting_approval') {
    return draft.moveTo(resumeStatus(c), 'Nothing waits for approval any more');
  }
  return null;
};

export const proposeAction = (
  cmd: CommandOf<'ProposeAction'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const state = draft.state;
  if (isTerminal(state.status)) {
    return domainError('CASE_IS_TERMINAL', `Case is ${state.status}`);
  }
  // An action is only ever for a guest of this case (never another guest's reservation).
  const reservationId = cmd.params.reservationId;
  if (typeof reservationId === 'string' && !state.refs.reservationIds.includes(reservationId)) {
    return domainError('RESERVATION_NOT_IN_CASE', `${reservationId} is not part of ${state.id}`);
  }
  const policy = resolveActionPolicy({
    type: cmd.actionType,
    amountEur: cmd.amountEur ?? null,
    params: cmd.params,
    state,
    now: ctx.now,
    data: ctx.data,
    jobs: ctx.jobs,
    config: ctx.config,
  });
  if (!policy.ok) return policy.error;
  const p = policy.value;
  const actor = cmd.actor;
  if (actor.source !== 'staff' && !isAutomation(actor)) {
    return deny(
      draft,
      'propose_action',
      null,
      'actor_cannot_propose',
      `${actor.source} cannot propose actions`,
      cmd.actionType,
    );
  }
  if (isAutomation(actor) && p.tier === 'human_only') {
    return deny(
      draft,
      'propose_action',
      null,
      'bot_cannot_propose_human_only',
      `${cmd.actionType} is human_only: only a person may propose it. ${p.notes.join(' ')}`,
      cmd.actionType,
    );
  }
  const action: Action = {
    id: ctx.ids.next('act'),
    type: cmd.actionType,
    tier: p.tier,
    requiredApprover: p.requiredApprover,
    needsOwnerConsent: p.needsOwnerConsent,
    consentId: null,
    state: 'proposed',
    amount: cmd.amountEur !== undefined ? { amount: cmd.amountEur, currency: 'EUR' } : null,
    params: cmd.params,
    reason: cmd.reason,
    policyNotes: [...p.notes],
    proposedBy: { source: actor.source, actorId: actorIdOf(actor) },
    proposedAt: iso(ctx.now),
    approvals: [],
    decidedAt: null,
    rejectedReason: null,
    executedAt: null,
    executedBy: null,
  };
  allow(
    draft,
    'propose_action',
    action,
    p.rule,
    `${p.tier}; approver ${approverLabel(p.requiredApprover)}${p.needsOwnerConsent ? '; owner consent needed' : ''}`,
  );
  draft.emit('ActionProposed', { action });
  return p.tier === 'safe_auto' ? null : syncApprovalStatus(draft);
};

export const approveAction = (
  cmd: CommandOf<'ApproveAction'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const found = findAction(draft.state, cmd.actionId);
  if (!found) return domainError('UNKNOWN_ACTION', `No action ${cmd.actionId}`);
  if (found.state !== 'proposed') {
    return domainError('ACTION_NOT_PENDING', `Action ${found.id} is ${found.state}`);
  }
  const actor = cmd.actor;
  if (!isStaff(actor)) {
    return deny(
      draft,
      'approve_action',
      found,
      'only_staff_approve',
      `${actor.source} can never approve or grant an action`,
    );
  }
  // A changed amount re-checks the ladder: above a team's limit it escalates to the next approver.
  if (
    cmd.amountEur !== undefined &&
    ctx.config.actions[found.type].approver.kind === 'compensation_ladder'
  ) {
    const to = approverForAmount(cmd.amountEur, ctx.config);
    if (
      approverLabel(to) !== approverLabel(found.requiredApprover) ||
      found.amount?.amount !== cmd.amountEur
    ) {
      draft.emit('ApprovalRerouted', {
        actionId: found.id,
        from: found.requiredApprover,
        to,
        amount: { amount: cmd.amountEur, currency: 'EUR' },
        reason: `Amount changed to ${cmd.amountEur} EUR`,
      });
    }
  }
  const action = findAction(draft.state, cmd.actionId) ?? found;
  const coverage = approvalCoverage(actor, action.requiredApprover);
  if (coverage === 'none') {
    const limit = compensationLimitOf(actor.team, ctx.config);
    const limitText =
      limit !== undefined && action.amount ? ` (${actor.team} may approve up to ${limit} EUR)` : '';
    return deny(
      draft,
      'approve_action',
      action,
      'outside_team_authority',
      `Needs ${approverLabel(action.requiredApprover)}${limitText}`,
    );
  }
  if (coverage !== 'full' && action.approvals.some((a) => a.actorId === actor.staffId)) {
    return deny(
      draft,
      'approve_action',
      action,
      'four_eyes',
      'The second approval must come from a different person',
    );
  }
  allow(
    draft,
    'approve_action',
    action,
    `approver:${approverLabel(action.requiredApprover)}`,
    `Approved by ${actor.team}`,
  );
  draft.emit('ActionApprovalAdded', {
    actionId: action.id,
    approval: {
      actorId: actor.staffId,
      team: actor.team,
      roles: [...actor.roles],
      at: iso(ctx.now),
      covers: coverage,
    },
  });
  const updated = findAction(draft.state, action.id) ?? action;
  if (coverage === 'full' || finopsAndSeniorComplete(updated)) {
    draft.emit('ActionApproved', { actionId: action.id, amount: updated.amount });
  }
  return syncApprovalStatus(draft);
};

export const rejectAction = (cmd: CommandOf<'RejectAction'>, draft: Draft): DomainError | null => {
  const action = findAction(draft.state, cmd.actionId);
  if (!action) return domainError('UNKNOWN_ACTION', `No action ${cmd.actionId}`);
  if (action.state !== 'proposed' && action.state !== 'approved') {
    return domainError('ACTION_NOT_PENDING', `Action ${action.id} is ${action.state}`);
  }
  const actor = cmd.actor;
  const isProposer =
    action.proposedBy.actorId !== null && action.proposedBy.actorId === actorIdOf(actor);
  if (
    !isProposer &&
    !(isStaff(actor) && approvalCoverage(actor, action.requiredApprover) !== 'none')
  ) {
    return deny(
      draft,
      'reject_action',
      action,
      'outside_team_authority',
      `Only ${approverLabel(action.requiredApprover)} or the proposer may reject`,
    );
  }
  allow(draft, 'reject_action', action, 'rejected', cmd.reason);
  draft.emit('ActionRejected', { actionId: action.id, reason: cmd.reason });
  releaseBlocked(draft, { kind: 'action', ref: action.id }, `Action ${action.id} was rejected`);
  return syncApprovalStatus(draft);
};

/**
 * The human whose approval lets an agent or the system run this action: the latest approver
 * (for FinOps + senior, the one who completed it). Staff executing it themselves → null.
 */
export const approvingHuman = (action: Action, actor: Actor): string | null =>
  isStaff(actor) ? null : (action.approvals.at(-1)?.actorId ?? null);

export const executeAction = (
  cmd: CommandOf<'ExecuteAction'>,
  draft: Draft,
): DomainError | null => {
  const action = findAction(draft.state, cmd.actionId);
  if (!action) return domainError('UNKNOWN_ACTION', `No action ${cmd.actionId}`);
  if (action.state === 'executed' || action.state === 'rejected') {
    return domainError('ACTION_NOT_PENDING', `Action ${action.id} is ${action.state}`);
  }
  const actor = cmd.actor;
  if (!isStaff(actor) && !isAutomation(actor)) {
    return deny(
      draft,
      'execute_action',
      action,
      'actor_cannot_execute',
      `${actor.source} cannot execute actions`,
    );
  }
  if (CODE_RELEASE_ACTIONS.includes(action.type)) {
    // A code is shown only to the verified guest, through ReleaseBackupCode (Phase 4).
    return deny(
      draft,
      'execute_action',
      action,
      'release_only_to_verified_guest',
      'Backup codes are released only to the verified guest (ReleaseBackupCode)',
    );
  }
  if (action.tier === 'human_only' && !isStaff(actor)) {
    return deny(
      draft,
      'execute_action',
      action,
      'bot_cannot_execute_human_only',
      'human_only: a person must execute it',
    );
  }
  if (action.tier !== 'safe_auto' && action.state !== 'approved') {
    return deny(
      draft,
      'execute_action',
      action,
      'needs_approval',
      `Waiting for ${approverLabel(action.requiredApprover)}`,
    );
  }
  if (!isConsentSatisfied(draft.state, action)) {
    const consent = consentForAction(draft.state, action);
    return deny(
      draft,
      'execute_action',
      action,
      'owner_consent_missing',
      consent
        ? `Owner consent ${consent.id} is ${consent.status}`
        : 'Owner consent was not requested yet (Property Management only)',
    );
  }
  if (!cmd.proof)
    return deny(
      draft,
      'execute_action',
      action,
      'execution_proof_required',
      'A receipt or typed human assertion is required; free text is not proof',
    );
  if (
    cmd.proof.kind === 'human_assertion' &&
    (!isStaff(actor) || cmd.proof.assertion.assertedBy !== actor.staffId)
  )
    return deny(
      draft,
      'execute_action',
      action,
      'assertion_actor_mismatch',
      'Only the authenticated staff member may assert an effect',
    );
  if (
    cmd.proof.kind === 'receipt' &&
    (actor.source !== 'system' || cmd.proof.receipt.status !== 'completed')
  )
    return deny(
      draft,
      'execute_action',
      action,
      'receipt_not_completed',
      'Only a worker may record a completed adapter receipt',
    );
  return draft.approvedBy(approvingHuman(action, actor), () =>
    executeApproved(draft, action, cmd.proof as NonNullable<typeof cmd.proof>),
  );
};

/** Execution and its consequences; every event carries the approving human (if any). */
const executeApproved = (
  draft: Draft,
  action: Action,
  proof: NonNullable<CommandOf<'ExecuteAction'>['proof']>,
): DomainError | null => {
  allow(draft, 'execute_action', action, `tier:${action.tier}`, 'All gates passed');
  draft.emit('ActionAuthorized', { actionId: action.id });
  draft.emit('ActionExecutionStarted', { actionId: action.id });
  draft.emit('ActionExecutionConfirmed', { actionId: action.id, proof });
  releaseBlocked(draft, { kind: 'action', ref: action.id }, `Action ${action.id} was executed`);

  const p = action.params;
  switch (action.type) {
    case 'approve_late_checkout':
      if (typeof p.reservationId === 'string' && typeof p.newCheckOutTime === 'string') {
        draft.emit('ReservationChangeRecorded', {
          change: {
            kind: 'late_checkout',
            reservationId: p.reservationId,
            newCheckOutTime: p.newCheckOutTime,
          },
        });
      }
      break;
    case 'approve_early_checkin':
      if (typeof p.reservationId === 'string' && typeof p.newCheckInTime === 'string') {
        draft.emit('ReservationChangeRecorded', {
          change: {
            kind: 'early_checkin',
            reservationId: p.reservationId,
            newCheckInTime: p.newCheckInTime,
          },
        });
      }
      break;
    case 'extend_stay':
      if (typeof p.reservationId === 'string' && typeof p.newDepartureDate === 'string') {
        draft.emit('ReservationChangeRecorded', {
          change: {
            kind: 'extension',
            reservationId: p.reservationId,
            newDepartureDate: p.newDepartureDate,
            newReservationId: typeof p.newReservationId === 'string' ? p.newReservationId : null,
          },
        });
      }
      break;
    case 'book_technician':
    case 'dispatch_field_ops':
      if (typeof p.visitAt === 'string') {
        draft.emit('ExpectedResolutionChanged', {
          at: p.visitAt,
          precision: 'time',
          waitingReason: 'technician_visit',
          reason: `${action.type} executed`,
        });
      }
      break;
    default:
      break;
  }
  const synced = syncApprovalStatus(draft);
  if (synced) return synced;
  // A booked visit means the case now waits on the technician.
  const after = draft.state;
  if ((after.status === 'in_progress' || after.status === 'open') && isWaitingExternally(after)) {
    return draft.moveTo('waiting_on_external', `${action.type} executed`);
  }
  return null;
};

export const requestOwnerConsent = (
  cmd: CommandOf<'RequestOwnerConsent'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const action = findAction(draft.state, cmd.actionId);
  if (!action) return domainError('UNKNOWN_ACTION', `No action ${cmd.actionId}`);
  const actor = cmd.actor;
  if (!isStaff(actor) || !PM_TEAMS.has(actor.team)) {
    return deny(
      draft,
      'request_owner_consent',
      action,
      'only_property_management_contacts_owners',
      'Owners talk only to Property Management (HOW_WE_WORK rules)',
    );
  }
  if (!action.needsOwnerConsent) {
    return domainError('CONSENT_NOT_NEEDED', `Action ${action.id} does not need owner consent`);
  }
  const existing = consentForAction(draft.state, action);
  if (existing && existing.status !== 'declined') return null;
  const consent = {
    id: ctx.ids.next('cns'),
    actionId: action.id,
    purpose: cmd.purpose,
    amountEur: action.amount?.amount ?? null,
    requestedAt: iso(ctx.now),
    requestedBy: actor.staffId,
    status: 'pending' as const,
    replies: [],
    ownerUnavailableUntil: null,
    decidedAt: null,
  };
  allow(
    draft,
    'request_owner_consent',
    action,
    'property_management_requests_consent',
    `Asked by ${cmd.channel}`,
  );
  draft.emit('OwnerConsentRequested', { consent });
  return null;
};

export const recordOwnerReply = (
  cmd: CommandOf<'RecordOwnerReply'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const consent = findConsent(draft.state, cmd.consentId);
  if (!consent) return domainError('UNKNOWN_CONSENT', `No consent ${cmd.consentId}`);
  if (consent.status !== 'pending') {
    return domainError('CONSENT_NOT_PENDING', `Consent ${consent.id} is ${consent.status}`);
  }
  const actor = cmd.actor;
  const allowedActor =
    (isStaff(actor) && PM_TEAMS.has(actor.team)) ||
    actor.source === 'system' ||
    (actor.source === 'external_party' && actor.party.kind === 'owner');
  const action = consent.actionId ? (findAction(draft.state, consent.actionId) ?? null) : null;
  if (!allowedActor) {
    return deny(
      draft,
      'record_owner_reply',
      action,
      'only_property_management_contacts_owners',
      'Owner replies are recorded by Property Management or the owner mailbox',
    );
  }
  const written = ctx.config.ownerConsent.writtenChannels.includes(cmd.channel);
  draft.emit('OwnerReplyRecorded', {
    consentId: consent.id,
    reply: cmd.reply,
    channel: cmd.channel,
    written,
    text: cmd.text ?? null,
    unavailableUntil: cmd.unavailableUntil ?? null,
  });
  if (cmd.reply === 'granted' && !written) {
    draft.emit('InternalNoteAdded', {
      noteId: ctx.ids.next('nte'),
      text: `Owner agreed by ${cmd.channel}. Not written consent: spending stays blocked until the owner confirms by email or letter.`,
    });
    return deny(
      draft,
      'record_owner_reply',
      action,
      'verbal_consent_does_not_unlock',
      `Consent by ${cmd.channel} is noted but only written consent unlocks spending`,
    );
  }
  if (cmd.reply === 'granted') {
    allow(
      draft,
      'record_owner_reply',
      action,
      'written_consent_unlocks',
      `Written consent by ${cmd.channel}`,
    );
    releaseBlocked(
      draft,
      { kind: 'owner_consent', ref: consent.id },
      `Owner consent ${consent.id} granted in writing`,
    );
  }
  if (cmd.reply === 'declined') {
    allow(
      draft,
      'record_owner_reply',
      action,
      'owner_declined',
      'The owner declined; the action cannot run',
    );
  }
  return syncApprovalStatus(draft);
};

export const overrideOwnerConsent = (
  cmd: CommandOf<'OverrideOwnerConsent'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const consent = findConsent(draft.state, cmd.consentId);
  if (!consent) return domainError('UNKNOWN_CONSENT', `No consent ${cmd.consentId}`);
  if (consent.status !== 'pending') {
    return domainError('CONSENT_NOT_PENDING', `Consent ${consent.id} is ${consent.status}`);
  }
  const action = consent.actionId ? (findAction(draft.state, consent.actionId) ?? null) : null;
  const actor = cmd.actor;
  const rules = ctx.config.ownerConsent.pmLeadOverride;
  const c = draft.state;
  if (!isStaff(actor) || !PM_TEAMS.has(actor.team) || !actor.roles.includes('lead')) {
    return deny(
      draft,
      'override_owner_consent',
      action,
      'only_pm_lead_overrides',
      'Only the Property Management lead on duty may decide without the owner',
    );
  }
  if (!rules.categories.includes(c.category) || !rules.priorities.includes(c.priority)) {
    return deny(
      draft,
      'override_owner_consent',
      action,
      'override_only_urgent_heating_water',
      `Override is only for ${rules.priorities.join('/')} ${rules.categories.join('/')} cases`,
    );
  }
  if (!action || !ctx.config.actions[action.type].pmLeadMayOverrideConsent) {
    return deny(
      draft,
      'override_owner_consent',
      action,
      'changes_to_the_flat_need_written_consent',
      'Changes to the flat always need the owner in writing',
    );
  }
  const waited = minutesBetween(new Date(consent.requestedAt), ctx.now);
  if (waited < rules.afterMinutes) {
    return deny(
      draft,
      'override_owner_consent',
      action,
      'wait_for_owner',
      `Only after ${rules.afterMinutes} min without written answer (waited ${waited} min)`,
    );
  }
  allow(draft, 'override_owner_consent', action, 'pm_lead_decides_after_60_min', cmd.reason);
  draft.emit('OwnerConsentOverridden', { consentId: consent.id, reason: cmd.reason });
  releaseBlocked(
    draft,
    { kind: 'owner_consent', ref: consent.id },
    `The PM lead decided without the owner (${consent.id})`,
  );
  return syncApprovalStatus(draft);
};
