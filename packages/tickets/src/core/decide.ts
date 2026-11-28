import type { Case, GuestFacts, Task } from '../domain/case.js';
import type { Command, CommandOf, CommandType, TaskDraft } from '../domain/commands.js';
import type { Actor } from '../domain/common.js';
import {
  type Category,
  type EventSource,
  GUEST_OWNER_TEAM,
  PRIORITY_RANK,
  type Priority,
  type Scope,
} from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { CaseEvent } from '../domain/events.js';
import type { GuestCaseInput } from '../domain/guest-case.js';
import {
  canTransition,
  closeBlockers,
  isTerminal,
  needsGuestConfirmation,
} from '../domain/status.js';
import { err, ok, type Result } from '../shared/result.js';
import { iso } from '../shared/time.js';
import type { DecideContext, HandlerContext } from './context.js';
import {
  approveAction,
  executeAction,
  overrideOwnerConsent,
  proposeAction,
  recordOwnerReply,
  rejectAction,
  requestOwnerConsent,
  syncApprovalStatus,
} from './decide-actions.js';
import { Draft } from './draft.js';
import { isStaff } from './policy.js';
import { applyPriorityFloors, findTask, higherPriority, pendingApprovals } from './queries.js';
import { computeDueAt } from './sla.js';

export type Decision = Result<readonly CaseEvent[], DomainError>;

const ALL: readonly EventSource[] = [
  'guest',
  'staff',
  'bot',
  'system',
  'arbio_data',
  'external_party',
];

/**
 * Which kinds of actor may send which command at all. Finer rules (tiers, approvers,
 * consent) live in the handlers and are recorded as PolicyEvaluated events.
 */
const ALLOWED_SOURCES: Readonly<Record<CommandType, readonly EventSource[]>> = {
  OpenCaseFromGuestCase: ['bot', 'staff', 'system'],
  OpenProactiveCase: ['system', 'staff', 'bot', 'arbio_data'],
  UpdateFacts: ['bot', 'staff', 'system'],
  ChangePriority: ['staff', 'system', 'bot'],
  AssignResponsibleTeam: ['staff', 'system'],
  AddTask: ['staff', 'system', 'bot'],
  HandOverTask: ['staff', 'system'],
  CompleteTask: ['staff', 'system'],
  CancelTask: ['staff', 'system'],
  ChangeStatus: ['staff', 'system'],
  AddInternalNote: ['staff', 'system', 'bot'],
  ProposeAction: ALL,
  ApproveAction: ALL,
  RejectAction: ['staff', 'bot', 'system'],
  ExecuteAction: ALL,
  RequestOwnerConsent: ALL,
  RecordOwnerReply: ALL,
  OverrideOwnerConsent: ALL,
  LinkConversation: ['staff', 'bot', 'system'],
  LinkReservation: ['staff', 'bot', 'system'],
  MergeIntoIncident: ['staff', 'system'],
  AttachChildCase: ['staff', 'system'],
  RecordGuestNotified: ['staff', 'bot', 'system'],
  GuestReportsFixed: ['guest', 'staff', 'bot'],
  GuestReportsStillBroken: ['guest', 'staff', 'bot'],
  GuestAnswers: ['guest', 'staff', 'bot'],
  // A finished job or a bot is never proof that the problem is gone (HOW_WE_WORK §7).
  ConfirmFix: ['staff'],
  RecordExternalReport: ['staff', 'system', 'bot', 'external_party'],
  SetExpectedResolution: ['staff', 'system', 'bot'],
  RecordReservationChange: ['staff', 'system', 'arbio_data'],
  LinkJob: ['staff', 'system', 'bot'],
  RecordJobChange: ['staff', 'system', 'arbio_data', 'external_party'],
  RaiseWarning: ['staff', 'system', 'bot', 'arbio_data'],
  Reopen: ['staff', 'system'],
  Cancel: ['staff', 'system'],
};

const RESERVATION_SCOPED: readonly Category[] = [
  'stay_change',
  'compensation',
  'double_booking',
  'parking',
  'item_request',
  'relocation',
  'noise',
];

const scopeFor = (category: Category): Scope =>
  RESERVATION_SCOPED.includes(category) ? 'reservation' : 'unit';

const guestMismatch = (actor: Actor, reservationId: string): boolean =>
  actor.source === 'guest' && actor.reservationId !== reservationId;

/**
 * decide(command, state, ctx) → events | DomainError.
 * Pure given ctx (clock, ids, data snapshot, job snapshot, config). All or nothing:
 * on error no event is produced.
 */
export const decide = (command: Command, state: Case | null, ctx: DecideContext): Decision => {
  const now = ctx.clock.now();
  const draft = new Draft(state, command.caseId, command.actor, iso(now));
  const opening = command.type === 'OpenCaseFromGuestCase' || command.type === 'OpenProactiveCase';
  if (!opening && !state) return err(domainError('CASE_NOT_FOUND', `No case ${command.caseId}`));
  if (opening && state) {
    return err(domainError('CASE_ALREADY_EXISTS', `Case ${command.caseId} already exists`));
  }
  if (!ALLOWED_SOURCES[command.type].includes(command.actor.source)) {
    if (!state) {
      return err(domainError('FORBIDDEN', `${command.actor.source} may not ${command.type}`));
    }
    draft.emit('PolicyEvaluated', {
      subject: 'command',
      actionType: null,
      actionId: null,
      allowed: false,
      rule: 'actor_not_allowed',
      reason: `${command.actor.source} may not ${command.type}`,
    });
    return ok(draft.events);
  }
  const problem = handle(command, draft, { ...ctx, now });
  return problem ? err(problem) : ok(draft.events);
};

const handle = (command: Command, draft: Draft, ctx: HandlerContext): DomainError | null => {
  switch (command.type) {
    case 'OpenCaseFromGuestCase':
      return openFromGuestCase(command, draft, ctx);
    case 'OpenProactiveCase':
      return openProactive(command, draft, ctx);
    case 'UpdateFacts':
      return updateFacts(command, draft, ctx);
    case 'ChangePriority':
      return changePriority(command, draft, ctx);
    case 'AssignResponsibleTeam':
      return active(draft) ?? assignTeam(command, draft);
    case 'AddTask':
      return active(draft) ?? addTask(command.task, draft, ctx);
    case 'HandOverTask':
      return handOverTask(command, draft, ctx);
    case 'CompleteTask':
      return completeTask(command, draft);
    case 'CancelTask': {
      const task = findOpenTask(draft.state, command.taskId);
      if (!task.ok) return task.error;
      draft.emit('TaskCancelled', { taskId: task.value.id, reason: command.reason });
      return null;
    }
    case 'ChangeStatus':
      return changeStatus(command, draft);
    case 'AddInternalNote':
      draft.emit('InternalNoteAdded', { noteId: ctx.ids.next('nte'), text: command.text });
      return null;
    case 'ProposeAction':
      return proposeAction(command, draft, ctx);
    case 'ApproveAction':
      return approveAction(command, draft, ctx);
    case 'RejectAction':
      return rejectAction(command, draft);
    case 'ExecuteAction':
      return executeAction(command, draft);
    case 'RequestOwnerConsent':
      return requestOwnerConsent(command, draft, ctx);
    case 'RecordOwnerReply':
      return recordOwnerReply(command, draft, ctx);
    case 'OverrideOwnerConsent':
      return overrideOwnerConsent(command, draft, ctx);
    case 'LinkConversation':
      if (!draft.state.linkedConversationIds.includes(command.conversationId)) {
        draft.emit('ConversationLinked', { conversationId: command.conversationId });
      }
      return null;
    case 'LinkReservation':
      return linkReservation(command, draft, ctx);
    case 'MergeIntoIncident':
      return mergeIntoIncident(command, draft);
    case 'AttachChildCase':
      return attachChild(command, draft, ctx);
    case 'RecordGuestNotified':
      return guestNotified(command, draft);
    case 'GuestReportsFixed':
      return guestReportsFixed(command, draft);
    case 'GuestReportsStillBroken':
      return guestReportsStillBroken(command, draft);
    case 'GuestAnswers':
      return guestAnswers(command, draft);
    case 'ConfirmFix':
      return confirmFix(command, draft, ctx);
    case 'RecordExternalReport':
      return externalReport(command, draft);
    case 'SetExpectedResolution':
      draft.emit('ExpectedResolutionChanged', {
        at: command.at,
        precision: command.precision,
        waitingReason: command.waitingReason,
        reason: command.reason,
      });
      return null;
    case 'RecordReservationChange':
      if (!draft.state.refs.reservationIds.includes(command.change.reservationId)) {
        return domainError(
          'RESERVATION_NOT_IN_CASE',
          `${command.change.reservationId} is not part of this case`,
        );
      }
      draft.emit('ReservationChangeRecorded', { change: command.change });
      return null;
    case 'LinkJob':
      if (command.taskId && !findTask(draft.state, command.taskId)) {
        return domainError('UNKNOWN_TASK', `No task ${command.taskId}`);
      }
      draft.emit('JobLinked', { jobId: command.jobId, taskId: command.taskId ?? null });
      return null;
    case 'RecordJobChange':
      return jobChange(command, draft);
    case 'RaiseWarning':
      draft.emit('WarningRaised', {
        warning: {
          code: command.code,
          message: command.message,
          at: draft.occurredAt,
          dueAt: command.dueAt,
          ref: command.ref,
        },
      });
      return null;
    case 'Reopen':
      return reopen(command.reason, draft);
    case 'Cancel': {
      const guard = active(draft);
      if (guard) return guard;
      draft.emit('CaseCancelled', { reason: command.reason });
      return draft.moveTo('cancelled', command.reason);
    }
  }
};

const active = (draft: Draft): DomainError | null =>
  isTerminal(draft.state.status)
    ? domainError('CASE_IS_TERMINAL', `Case is ${draft.state.status}`)
    : null;

const factsOf = (g: GuestCaseInput): GuestFacts => ({
  summary: g.summary,
  symptoms: [...g.symptoms],
  selfHelpTried: [...g.selfHelpTried],
  guestRequests: [...g.guestRequests],
  vulnerableGuests: g.vulnerableGuests,
  reviewThreat: g.reviewThreat,
  demandedCompensation: g.demandedCompensation,
  impact: g.impact,
  language: g.language,
});

const openFromGuestCase = (
  cmd: CommandOf<'OpenCaseFromGuestCase'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const g = cmd.guestCase;
  const reservation = ctx.data.reservation(g.reservationId);
  if (!reservation) return domainError('UNKNOWN_RESERVATION', `No reservation ${g.reservationId}`);
  if (g.unitId && g.unitId !== reservation.unitResourceId) {
    return domainError('FACT_MISMATCH', `Unit ${g.unitId} is not the unit of ${g.reservationId}`, {
      reservationUnit: reservation.unitResourceId,
    });
  }
  const unitId = reservation.unitResourceId;
  const unit = ctx.data.resolveUnit(unitId);
  if (!unit) return domainError('UNKNOWN_UNIT', `No unit ${unitId}`);
  const priority = applyPriorityFloors(
    g.suggestedPriority,
    g.category,
    g.vulnerableGuests,
    ctx.config,
  );
  const responsibleTeam = g.category === 'double_booking' ? 'central_ops' : GUEST_OWNER_TEAM;
  const dueAt = computeDueAt(priority, new Date(g.reportedAt), responsibleTeam, ctx.config);
  draft.emit('CaseOpened', {
    title: g.title,
    category: g.category,
    priority,
    scope: scopeFor(g.category),
    refs: {
      reservationIds: [reservation.resourceId],
      unitIds: [unitId],
      buildingId: unit.building.resourceId,
      propertyId: unit.property.resourceId,
    },
    affectedReservations: [
      {
        reservationId: reservation.resourceId,
        unitId,
        relation: 'reporter',
        language: reservation.guest.preferredLanguage,
      },
    ],
    responsibleTeam,
    guestOwnerTeam: GUEST_OWNER_TEAM,
    guestVisibility: 'always',
    linkedConversationIds: [g.conversationId],
    dueAt: iso(dueAt),
    isBuildingEmergency: false,
    origin: { kind: 'guest_case', detector: null, dedupeKey: null },
    facts: factsOf(g),
    extractionId: g.extractionId,
    waitingReason: null,
    expectedResolutionAt: null,
  });
  return null;
};

const openProactive = (
  cmd: CommandOf<'OpenProactiveCase'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const p = cmd.proposal;
  for (const unitId of p.unitIds) {
    if (!ctx.data.unit(unitId)) return domainError('UNKNOWN_UNIT', `No unit ${unitId}`);
  }
  const dueAt = computeDueAt(p.priority, ctx.now, p.responsibleTeam, ctx.config);
  draft.emit('CaseOpened', {
    title: p.title,
    category: p.category,
    priority: p.priority,
    scope: p.scope,
    refs: {
      reservationIds: p.affectedReservations.map((r) => r.reservationId),
      unitIds: [...p.unitIds],
      buildingId: p.buildingId,
      propertyId: p.propertyId,
    },
    affectedReservations: [...p.affectedReservations],
    responsibleTeam: p.responsibleTeam,
    guestOwnerTeam: p.affectedReservations.length > 0 ? GUEST_OWNER_TEAM : null,
    guestVisibility: p.guestVisibility,
    linkedConversationIds: [],
    dueAt: iso(dueAt),
    isBuildingEmergency: p.isBuildingEmergency,
    origin: { kind: 'detector', detector: p.detector, dedupeKey: p.dedupeKey },
    facts: null,
    extractionId: null,
    waitingReason: p.waitingReason,
    expectedResolutionAt: p.expectedResolutionAt,
  });
  for (const task of p.tasks) addTask(task, draft, ctx);
  for (const w of p.warnings) {
    draft.emit('WarningRaised', { warning: { ...w, at: draft.occurredAt } });
  }
  for (const text of p.notes)
    draft.emit('InternalNoteAdded', { noteId: ctx.ids.next('nte'), text });
  return null;
};

const updateFacts = (
  cmd: CommandOf<'UpdateFacts'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  const c = draft.state;
  const g = cmd.guestCase;
  if (c.factsHistory.some((r) => r.extractionId === g.extractionId)) return null; // idempotent
  if (!c.refs.reservationIds.includes(g.reservationId)) {
    return domainError('RESERVATION_NOT_IN_CASE', `${g.reservationId} is not part of this case`);
  }
  const next = factsOf(g);
  const previous = c.facts;
  const changed: string[] = (Object.keys(next) as (keyof GuestFacts)[]).filter(
    (k) => JSON.stringify(next[k]) !== JSON.stringify(previous?.[k]),
  );
  if (g.title !== c.title) changed.push('title');
  if (g.category !== c.category) changed.push('category');
  draft.emit('FactsUpdated', {
    extractionId: g.extractionId,
    facts: next,
    changed: [...new Set(changed)],
    title: g.title,
    category: g.category,
  });
  if (!c.linkedConversationIds.includes(g.conversationId)) {
    draft.emit('ConversationLinked', { conversationId: g.conversationId });
  }
  // Extraction may raise priority, never lower it (only staff may lower).
  const floor = applyPriorityFloors(
    g.suggestedPriority,
    g.category,
    g.vulnerableGuests,
    ctx.config,
  );
  const target = higherPriority(c.priority, floor);
  if (target !== c.priority) raisePriority(draft, target, 'Updated guest facts', ctx);
  return null;
};

const raisePriority = (draft: Draft, to: Priority, reason: string, ctx: HandlerContext): void => {
  const c = draft.state;
  const candidate = computeDueAt(to, ctx.now, c.responsibleTeam, ctx.config);
  const dueAt =
    c.dueAt && new Date(c.dueAt).getTime() < candidate.getTime() ? c.dueAt : iso(candidate);
  draft.emit('PriorityChanged', { from: c.priority, to, dueAt, reason });
};

const changePriority = (
  cmd: CommandOf<'ChangePriority'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  const c = draft.state;
  if (cmd.priority === c.priority) return null;
  const lowering = PRIORITY_RANK[cmd.priority] < PRIORITY_RANK[c.priority];
  if (lowering && !isStaff(cmd.actor)) {
    draft.emit('PolicyEvaluated', {
      subject: 'change_priority',
      actionType: null,
      actionId: null,
      allowed: false,
      rule: 'only_staff_lower_priority',
      reason: `${cmd.actor.source} may raise but never lower priority`,
    });
    return null;
  }
  if (lowering) {
    draft.emit('PriorityChanged', {
      from: c.priority,
      to: cmd.priority,
      dueAt: c.dueAt,
      reason: cmd.reason,
    });
    return null;
  }
  raisePriority(draft, cmd.priority, cmd.reason, ctx);
  return null;
};

const assignTeam = (cmd: CommandOf<'AssignResponsibleTeam'>, draft: Draft): DomainError | null => {
  const from = draft.state.responsibleTeam;
  if (from !== cmd.team)
    draft.emit('ResponsibleTeamChanged', { from, to: cmd.team, reason: cmd.reason });
  return null;
};

export const buildTask = (t: TaskDraft, c: Case, ctx: HandlerContext): Task => {
  const priority = t.priority ?? c.priority;
  return {
    id: ctx.ids.next('tsk'),
    kind: t.kind,
    team: t.team,
    description: t.description,
    status: 'open',
    priority,
    dueAt: t.dueAt ?? iso(computeDueAt(priority, ctx.now, t.team, ctx.config)),
    jobId: t.jobId ?? null,
    externalParty: t.externalParty ?? null,
    blockedBy: t.blockedBy ?? null,
    needsLead: t.needsLead ?? false,
    createdAt: iso(ctx.now),
    completedAt: null,
    outcome: null,
    handovers: [],
  };
};

const addTask = (t: TaskDraft, draft: Draft, ctx: HandlerContext): DomainError | null => {
  draft.emit('TaskAdded', { task: buildTask(t, draft.state, ctx) });
  return null;
};

const findOpenTask = (c: Case, taskId: string): Result<Task, DomainError> => {
  const task = findTask(c, taskId);
  if (!task) return err(domainError('UNKNOWN_TASK', `No task ${taskId}`));
  if (task.status !== 'open')
    return err(domainError('TASK_NOT_OPEN', `Task ${taskId} is ${task.status}`));
  return ok(task);
};

const handOverTask = (
  cmd: CommandOf<'HandOverTask'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const task = findOpenTask(draft.state, cmd.taskId);
  if (!task.ok) return task.error;
  if (task.value.team === cmd.toTeam) return null;
  draft.emit('TaskHandedOver', {
    taskId: task.value.id,
    fromTeam: task.value.team,
    toTeam: cmd.toTeam,
    reason: cmd.reason,
    dueAt:
      task.value.dueAt ?? iso(computeDueAt(task.value.priority, ctx.now, cmd.toTeam, ctx.config)),
  });
  return null;
};

const completeTask = (cmd: CommandOf<'CompleteTask'>, draft: Draft): DomainError | null => {
  const task = findOpenTask(draft.state, cmd.taskId);
  if (!task.ok) return task.error;
  const actor = cmd.actor;
  if (
    task.value.needsLead &&
    !(isStaff(actor) && actor.team === task.value.team && actor.roles.includes('lead'))
  ) {
    draft.emit('PolicyEvaluated', {
      subject: 'complete_task',
      actionType: null,
      actionId: null,
      allowed: false,
      rule: 'needs_team_lead',
      reason: `Only the ${task.value.team} lead may complete this task`,
    });
    return null;
  }
  draft.emit('TaskCompleted', { taskId: task.value.id, outcome: cmd.outcome ?? null });
  return null;
};

const changeStatus = (cmd: CommandOf<'ChangeStatus'>, draft: Draft): DomainError | null => {
  const c = draft.state;
  if (cmd.to === 'merged' || cmd.to === 'cancelled') {
    return domainError(
      'INVALID_TRANSITION',
      `Use ${cmd.to === 'merged' ? 'MergeIntoIncident' : 'Cancel'}`,
    );
  }
  if (cmd.to === 'resolved_pending_guest_notice') {
    return domainError(
      'INVALID_TRANSITION',
      'Use ConfirmFix or GuestReportsFixed to confirm a fix',
    );
  }
  if (cmd.to === 'awaiting_approval' && pendingApprovals(c).length === 0) {
    return domainError('INVALID_TRANSITION', 'Nothing waits for approval');
  }
  if (c.status !== cmd.to && !canTransition(c.status, cmd.to)) {
    return domainError('INVALID_TRANSITION', `Cannot go from ${c.status} to ${cmd.to}`, {
      from: c.status,
      to: cmd.to,
    });
  }
  if (cmd.to === 'closed') {
    const blockers = closeBlockers(c);
    if (blockers.length > 0) {
      return domainError('CLOSE_GUARD_FAILED', `Case cannot close: ${blockers.join(', ')}`, {
        blockers,
      });
    }
  }
  return draft.moveTo(cmd.to, cmd.reason);
};

const linkReservation = (
  cmd: CommandOf<'LinkReservation'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  const reservation = ctx.data.reservation(cmd.reservationId);
  if (!reservation)
    return domainError('UNKNOWN_RESERVATION', `No reservation ${cmd.reservationId}`);
  if (draft.state.affectedReservations.some((r) => r.reservationId === cmd.reservationId))
    return null;
  draft.emit('ReservationLinked', {
    reservation: {
      reservationId: reservation.resourceId,
      unitId: reservation.unitResourceId,
      relation: cmd.relation,
      language: reservation.guest.preferredLanguage,
    },
    reason: cmd.reason,
  });
  return null;
};

const mergeIntoIncident = (
  cmd: CommandOf<'MergeIntoIncident'>,
  draft: Draft,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  if (cmd.incidentId === draft.caseId)
    return domainError('MERGE_NOT_ALLOWED', 'A case cannot merge into itself');
  if (draft.state.childCaseIds.length > 0) {
    return domainError('MERGE_NOT_ALLOWED', 'An incident cannot merge into another incident');
  }
  draft.emit('MergedIntoIncident', { incidentId: cmd.incidentId });
  return draft.moveTo('merged', `Merged into building incident ${cmd.incidentId}`);
};

/**
 * Incident side of a merge. Merge only when the units share the incident's building AND that
 * building has a shared system for this category AND the categories match.
 */
const attachChild = (
  cmd: CommandOf<'AttachChildCase'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  const c = draft.state;
  if (c.scope !== 'building' && c.scope !== 'property') {
    return domainError('NOT_AN_INCIDENT', `Case ${c.id} has scope ${c.scope}`);
  }
  const buildingId = c.refs.buildingId;
  const shared = buildingId ? ctx.config.sharedBuildingSystems[buildingId] : undefined;
  if (cmd.childCategory !== c.category) {
    return domainError(
      'MERGE_NOT_ALLOWED',
      `Category ${cmd.childCategory} does not match ${c.category}`,
    );
  }
  if (!shared?.categories.includes(c.category)) {
    return domainError(
      'MERGE_NOT_ALLOWED',
      `Building ${buildingId} has no shared system for ${c.category}`,
    );
  }
  const outside = cmd.unitIds.filter((u) => ctx.data.buildingIdOf(u) !== buildingId);
  if (outside.length > 0) {
    return domainError(
      'MERGE_NOT_ALLOWED',
      `Units ${outside.join(', ')} are not in building ${buildingId}`,
    );
  }
  draft.emit('ChildCaseAttached', {
    childCaseId: cmd.childCaseId,
    reservations: cmd.reservations,
    unitIds: cmd.unitIds,
    conversationIds: cmd.conversationIds,
  });
  return null;
};

const guestNotified = (cmd: CommandOf<'RecordGuestNotified'>, draft: Draft): DomainError | null => {
  const c = draft.state;
  if (!c.affectedReservations.some((r) => r.reservationId === cmd.reservationId)) {
    return domainError('RESERVATION_NOT_IN_CASE', `${cmd.reservationId} is not part of this case`);
  }
  draft.emit('GuestNotified', {
    notice: {
      reservationId: cmd.reservationId,
      at: draft.occurredAt,
      kind: cmd.kind,
      channel: cmd.channel,
      templateKey: cmd.templateKey ?? null,
    },
  });
  if (
    draft.state.status === 'resolved_pending_guest_notice' &&
    closeBlockers(draft.state).length === 0
  ) {
    return draft.moveTo('closed', 'Fix confirmed and every guest told');
  }
  return null;
};

const guestReportsFixed = (
  cmd: CommandOf<'GuestReportsFixed'>,
  draft: Draft,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  if (guestMismatch(cmd.actor, cmd.reservationId)) {
    return domainError('FORBIDDEN', 'A guest can only speak for their own reservation');
  }
  if (!draft.state.refs.reservationIds.includes(cmd.reservationId)) {
    return domainError('RESERVATION_NOT_IN_CASE', `${cmd.reservationId} is not part of this case`);
  }
  draft.emit('FixReported', {
    by: { source: 'guest', actorId: cmd.reservationId },
    text: cmd.text ?? 'Guest says it works again',
  });
  draft.emit('FixConfirmed', { by: 'guest', reservationId: cmd.reservationId });
  return draft.moveTo('resolved_pending_guest_notice', 'The guest confirmed the fix');
};

const reopen = (reason: string, draft: Draft): DomainError | null => {
  const s = draft.state.status;
  if (s !== 'closed' && s !== 'resolved_pending_guest_notice' && s !== 'fix_reported') {
    return domainError('NOTHING_TO_REOPEN', `Case is ${s}`);
  }
  draft.emit('CaseReopened', { reason });
  return draft.moveTo('in_progress', reason);
};

const guestReportsStillBroken = (
  cmd: CommandOf<'GuestReportsStillBroken'>,
  draft: Draft,
): DomainError | null => {
  if (guestMismatch(cmd.actor, cmd.reservationId)) {
    return domainError('FORBIDDEN', 'A guest can only speak for their own reservation');
  }
  if (!draft.state.refs.reservationIds.includes(cmd.reservationId)) {
    return domainError('RESERVATION_NOT_IN_CASE', `${cmd.reservationId} is not part of this case`);
  }
  draft.emit('FixDisputed', { reservationId: cmd.reservationId, text: cmd.text });
  const s = draft.state.status;
  if (s === 'closed' || s === 'resolved_pending_guest_notice' || s === 'fix_reported') {
    return reopen(`Guest reports it is still broken: ${cmd.text}`, draft);
  }
  return null;
};

const guestAnswers = (cmd: CommandOf<'GuestAnswers'>, draft: Draft): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  if (guestMismatch(cmd.actor, cmd.reservationId)) {
    return domainError('FORBIDDEN', 'A guest can only speak for their own reservation');
  }
  draft.emit('GuestAnswered', {
    reservationId: cmd.reservationId,
    actionId: cmd.actionId ?? null,
    answer: cmd.answer,
    text: cmd.text ?? null,
  });
  if (cmd.answer === 'accepts' && needsGuestConfirmation(draft.state)) {
    draft.emit('FixConfirmed', { by: 'guest', reservationId: cmd.reservationId });
    return draft.moveTo('resolved_pending_guest_notice', 'The guest confirmed the move');
  }
  if (draft.state.status === 'waiting_on_guest')
    return draft.moveTo('in_progress', 'The guest answered');
  return null;
};

const confirmFix = (
  cmd: CommandOf<'ConfirmFix'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  if (needsGuestConfirmation(draft.state)) {
    return domainError(
      'GUEST_CONFIRMATION_REQUIRED',
      'A move closes only when the guest confirms; no answer is not a yes',
    );
  }
  if (cmd.note) draft.emit('InternalNoteAdded', { noteId: ctx.ids.next('nte'), text: cmd.note });
  draft.emit('FixConfirmed', { by: 'staff', reservationId: null });
  return draft.moveTo('resolved_pending_guest_notice', 'Staff confirmed the fix');
};

const externalReport = (
  cmd: CommandOf<'RecordExternalReport'>,
  draft: Draft,
): DomainError | null => {
  const guard = active(draft);
  if (guard) return guard;
  draft.emit('ExternalPartyReported', {
    report: { at: draft.occurredAt, party: cmd.party, outcome: cmd.outcome, text: cmd.text },
  });
  const kind = cmd.outcome.kind;
  const c = draft.state;
  if (kind === 'fixed') {
    draft.emit('FixReported', {
      by: { source: 'external_party', actorId: cmd.party.name },
      text: cmd.text,
    });
    return draft.moveTo('fix_reported', `${cmd.party.name} reports it is fixed`);
  }
  if ((kind === 'plan' || kind === 'needs_part') && pendingApprovals(c).length === 0) {
    return draft.moveTo('waiting_on_external', `${cmd.party.name}: ${kind.replace('_', ' ')}`);
  }
  if (kind === 'no_fix_possible' && c.status === 'waiting_on_external') {
    return draft.moveTo('in_progress', `${cmd.party.name} cannot fix it`);
  }
  return syncApprovalStatus(draft);
};

const jobChange = (cmd: CommandOf<'RecordJobChange'>, draft: Draft): DomainError | null => {
  const c = draft.state;
  draft.emit('JobChangeRecorded', {
    jobId: cmd.jobId,
    change: cmd.change,
    scheduledDate: cmd.scheduledDate ?? null,
    scheduledTime: cmd.scheduledTime ?? null,
    note: cmd.note ?? null,
  });
  // A finished repair job is reported, not confirmed: "the job is closed but the problem is still there".
  const repairTask = c.tasks.find((t) => t.jobId === cmd.jobId && t.kind === 'repair');
  if (
    cmd.change === 'finished' &&
    repairTask &&
    !isTerminal(c.status) &&
    c.fix.reportedAt === null
  ) {
    draft.emit('FixReported', {
      by: { source: draft.actor.source, actorId: null },
      text: `Job ${cmd.jobId} marked finished`,
    });
    return draft.moveTo('fix_reported', `Job ${cmd.jobId} finished; waiting for confirmation`);
  }
  return null;
};
