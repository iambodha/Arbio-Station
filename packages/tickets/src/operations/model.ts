import {
  ActionSchema,
  AgentModeSchema,
  ApprovalCardSchema,
  actorRefOf,
  CaseNoteSchema,
  CaseSchema,
  type CaseState,
  CaseStateSchema,
  canTransition,
  canTransitionAction,
  type DomainEvent,
  DomainEventSchema,
  EscalationSchema,
  ExecutionProofSchema,
  eventEnvelope,
  isTerminalCaseState,
  LinkExplanationSchema,
  NextEventSchema,
  PolicyDecisionSchema,
  ProblemSchema,
  type RequestContext,
  ResolutionSchema,
  ToolReceiptSchema,
  WaitingOnSchema,
} from '@arbio-station/contracts-core';
import { z } from 'zod';

/** The persisted operational aggregate. Legacy ticket streams remain readable separately. */
export const OperationsSnapshotSchema = z.object({
  fixReportedAt: z.record(z.string(), z.string()).optional(),
  executionAttempts: z
    .record(
      z.string(),
      z.object({ adapterId: z.string(), adapterMode: z.enum(['simulated', 'sandbox', 'live']) }),
    )
    .optional(),
  case: CaseSchema,
  problems: z.array(ProblemSchema).min(1),
  actions: z.array(ActionSchema),
  resolutions: z.array(ResolutionSchema),
  notes: z.array(CaseNoteSchema),
  approvals: z.array(ApprovalCardSchema).default([]),
  approvalVotes: z
    .array(
      z.object({
        approvalId: z.string(),
        staffId: z.string(),
        coverage: z.enum(['finops', 'senior']),
        at: z.string(),
      }),
    )
    .default([]),
});
export type OperationsSnapshot = z.infer<typeof OperationsSnapshotSchema>;

const transition = {
  to: CaseStateSchema,
  reason: z.string().min(1).max(100),
  nextEvent: NextEventSchema.nullable(),
  waitingOn: WaitingOnSchema.nullable().default(null),
  escalation: EscalationSchema.nullable().default(null),
  cancellation: CaseSchema.shape.cancellation.default(null),
};

/** Internal, validated commands. Identity and time always come from trusted context/ports. */
export const OperationsCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), case: CaseSchema, problem: ProblemSchema }),
  z.strictObject({ type: z.literal('transition'), ...transition }),
  z.strictObject({
    type: z.literal('add_problem'),
    problem: ProblemSchema,
    explanation: LinkExplanationSchema,
  }),
  z.strictObject({
    type: z.literal('report_fix'),
    problemId: z.string(),
    nextEvent: NextEventSchema,
  }),
  z.strictObject({ type: z.literal('record_resolution'), resolution: ResolutionSchema }),
  z.strictObject({ type: z.literal('propose_action'), action: ActionSchema }),
  z.strictObject({
    type: z.literal('authorize_action'),
    actionId: z.string(),
    policy: PolicyDecisionSchema,
    approval: ApprovalCardSchema.optional(),
  }),
  z.strictObject({ type: z.literal('expire_approval'), approvalId: z.string() }),
  z.strictObject({
    type: z.literal('decide_approval'),
    approvalId: z.string(),
    decision: z.enum(['approve', 'reject', 'take_over']),
    note: z.string().max(2000).nullable(),
  }),
  z.strictObject({
    type: z.literal('start_action'),
    actionId: z.string(),
    executionId: z.string(),
    adapterId: z.string(),
    adapterMode: z.enum(['simulated', 'sandbox', 'live']),
    retryAuthorized: z.boolean().optional(),
    continuingAttempt: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('cancel_action'),
    actionId: z.string(),
    reason: z.string().min(1).max(1000),
  }),
  z.strictObject({
    type: z.literal('confirm_action'),
    actionId: z.string(),
    proof: ExecutionProofSchema,
  }),
  z.strictObject({
    type: z.literal('fail_action'),
    actionId: z.string(),
    failure: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }),
  }),
  z.strictObject({
    type: z.literal('unknown_action'),
    actionId: z.string(),
    reason: z.enum(['timeout', 'connection_lost', 'ambiguous_response', 'provider_pending']),
  }),
  z.strictObject({
    type: z.literal('pending_action'),
    actionId: z.string(),
    receipt: ToolReceiptSchema,
  }),
  z.strictObject({ type: z.literal('add_note'), note: CaseNoteSchema }),
  z.strictObject({ type: z.literal('set_next_event'), nextEvent: NextEventSchema }),
  z.strictObject({ type: z.literal('assign_followup'), staffId: z.string().min(1) }),
  z.strictObject({ type: z.literal('claim') }),
  z.strictObject({ type: z.literal('release'), reason: z.string().max(1000).nullable() }),
  z.strictObject({
    type: z.literal('set_agent_mode'),
    mode: AgentModeSchema,
    reason: z.string().max(1000).nullable(),
  }),
]);
export type OperationsCommand = z.input<typeof OperationsCommandSchema>;

/**
 * Canonical public event plus a validated after-image for deterministic replay. The after-image
 * is private storage metadata, never a guest event payload. It also makes legacy upcasting
 * independent of the historical decider's rules.
 */
export const OperationsEventSchema = z.object({
  event: DomainEventSchema,
  snapshot: OperationsSnapshotSchema,
});
export type OperationsEvent = z.infer<typeof OperationsEventSchema>;

export class OperationsError extends Error {
  constructor(
    readonly code:
      | 'forbidden'
      | 'invalid_transition'
      | 'validation_failed'
      | 'not_found'
      | 'precondition_failed',
    message: string,
  ) {
    super(message);
  }
}
export const requireOperation = (condition: unknown, message: string): void => {
  if (!condition) throw new OperationsError('validation_failed', message);
};

export const assertSnapshot = (s: OperationsSnapshot): void => {
  OperationsSnapshotSchema.parse(s);
  const c = s.case;
  requireOperation(
    s.problems.some((p) => p.id === c.primaryProblemId),
    'Primary problem missing',
  );
  requireOperation(
    new Set(c.problemIds).size === c.problemIds.length && s.problems.length === c.problemIds.length,
    'Problem membership mismatch',
  );
  for (const p of s.problems) {
    requireOperation(
      p.caseId === c.id && p.tenantId === c.tenantId && c.problemIds.includes(p.id),
      'Problem belongs to another case or tenant',
    );
  }
  if (!isTerminalCaseState(c.state))
    requireOperation(c.nextEvent, 'Every unresolved case needs a next event and deadline');
  if (c.state === 'waiting') requireOperation(c.waitingOn, 'Waiting needs a named party');
  if (c.state === 'needs_human')
    requireOperation(c.escalation, 'Needs human requires an escalation');
  if (c.state === 'executing')
    requireOperation(
      s.actions.some((a) => a.state === 'authorized' || a.state === 'executing'),
      'Executing needs an active action',
    );
  if (c.state === 'cancelled') requireOperation(c.cancellation, 'Cancellation requires a reason');
  if (c.state === 'resolved') {
    requireOperation(c.resolutionId, 'Resolved needs a resolution');
    for (const p of s.problems.filter(
      (p) => p.status !== 'dismissed' && p.status !== 'duplicate',
    )) {
      requireOperation(
        s.resolutions.some(
          (r) => r.id === p.resolutionId && r.problemId === p.id && r.verdict === 'resolved',
        ),
        'Every active problem needs a verified resolution',
      );
    }
  }
  for (const a of s.actions) {
    requireOperation(
      a.tenantId === c.tenantId &&
        a.caseId === c.id &&
        (!a.problemId || c.problemIds.includes(a.problemId)),
      'Action outside case',
    );
    requireOperation(
      (a.state === 'confirmed') === (a.proof !== null),
      'Confirmed action requires proof',
    );
  }
};

export interface OperationsDecisionContext {
  readonly request: RequestContext;
  readonly now: string;
  readonly eventId: () => string;
}

/** Pure decider: no clock, network, process locks or adapter calls. */
export const decideCase = (
  previous: OperationsSnapshot | null,
  caseId: string,
  input: OperationsCommand,
  ctx: OperationsDecisionContext,
): OperationsEvent[] => {
  const cmd = OperationsCommandSchema.parse(input);
  const { request, now } = ctx;
  if (previous && previous.case.tenantId !== request.tenantId)
    throw new OperationsError('not_found', 'Case not found');
  let s: OperationsSnapshot;
  if (cmd.type === 'open') {
    requireOperation(!previous, 'Case already exists');
    requireOperation(
      cmd.case.id === caseId && cmd.case.tenantId === request.tenantId,
      'Invalid case identity',
    );
    requireOperation(
      cmd.case.state === 'new' && cmd.case.version === 1 && cmd.case.resolutionId === null,
      'Open only in new state',
    );
    requireOperation(
      cmd.problem.status === 'active' && cmd.problem.resolutionId === null,
      'New problem must be active',
    );
    s = {
      case: cmd.case,
      problems: [cmd.problem],
      actions: [],
      resolutions: [],
      notes: [],
      approvals: [],
      approvalVotes: [],
    };
  } else {
    if (!previous) throw new OperationsError('not_found', 'Case not found');
    s = structuredClone(previous);
  }
  const emitted: OperationsEvent[] = [];
  let seq = previous?.case.version ?? 0;
  const emit = (type: DomainEvent['type'], data: unknown) => {
    const event = DomainEventSchema.parse({
      ...eventEnvelope(ctx.eventId(), type),
      schemaVersion: 1,
      occurredAt: now,
      tenantId: request.tenantId,
      streamId: caseId,
      seq: ++seq,
      actor: actorRefOf(request.actor),
      correlationId: request.correlationId,
      causationId: null,
      data,
    });
    s.case = { ...s.case, version: seq, updatedAt: now };
    assertSnapshot(s);
    emitted.push({ event, snapshot: structuredClone(s) });
  };
  const move = (
    to: CaseState,
    fields: Omit<z.infer<typeof OperationsCommandSchema> & { type: 'transition' }, 'type'>,
  ) => {
    const from = s.case.state;
    if (!canTransition(from, to))
      throw new OperationsError('invalid_transition', `${from} cannot transition to ${to}`);
    s.case = {
      ...s.case,
      state: to,
      nextEvent: fields.nextEvent,
      waitingOn: fields.waitingOn,
      escalation: fields.escalation,
      cancellation: fields.cancellation,
    };
    if (to === 'investigating' && isTerminalCaseState(from)) {
      s.case.resolutionId = null;
      s.fixReportedAt = {};
      s.problems = s.problems.map((p) =>
        p.status === 'resolved' ? { ...p, status: 'active', resolutionId: null } : p,
      );
    }
    emit('case.state_changed', {
      caseId,
      from,
      to,
      reason: fields.reason,
      escalation: fields.escalation,
      waitingOn: fields.waitingOn,
      nextEvent: fields.nextEvent,
    });
  };
  const actionOf = (id: string) => {
    const a = s.actions.find((a) => a.id === id);
    if (!a) throw new OperationsError('not_found', 'Action not found');
    return a;
  };
  const changeAction = (
    a: OperationsSnapshot['actions'][number],
    state: OperationsSnapshot['actions'][number]['state'],
  ) => {
    if (!canTransitionAction(a.state, state))
      throw new OperationsError('invalid_transition', `${a.state} cannot transition to ${state}`);
    a.state = state;
    a.updatedAt = now;
  };
  const finishExecution = () => {
    if (
      s.case.state === 'executing' &&
      !s.actions.some((a) => a.state === 'authorized' || a.state === 'executing')
    ) {
      move('investigating', {
        to: 'investigating',
        reason: 'execution_outcome_recorded',
        nextEvent: s.case.nextEvent,
        waitingOn: null,
        escalation: null,
        cancellation: null,
      });
    }
  };
  switch (cmd.type) {
    case 'open':
      emit('case.opened', {
        caseId,
        primaryProblemId: s.case.primaryProblemId,
        title: s.case.title,
        priority: s.case.priority,
        owner: s.case.owner,
      });
      emit('problem.opened', {
        caseId,
        problemId: cmd.problem.id,
        title: cmd.problem.title,
        fingerprint: cmd.problem.fingerprint,
      });
      break;
    case 'transition':
      move(cmd.to, cmd);
      break;
    case 'add_problem':
      requireOperation(
        !isTerminalCaseState(s.case.state),
        'Cannot add problems to a terminal case',
      );
      requireOperation(!s.case.problemIds.includes(cmd.problem.id), 'Problem already linked');
      s.problems.push(cmd.problem);
      s.case.problemIds.push(cmd.problem.id);
      emit('problem.opened', {
        caseId,
        problemId: cmd.problem.id,
        title: cmd.problem.title,
        fingerprint: cmd.problem.fingerprint,
      });
      emit('case.linked', {
        caseId,
        link: { kind: 'problem', id: cmd.problem.id },
        explanation: cmd.explanation,
      });
      break;
    case 'report_fix':
      requireOperation(s.case.problemIds.includes(cmd.problemId), 'Unknown problem');
      // A report is a claim, including when made by the agent. It never confirms a fix.
      if (s.case.state !== 'verifying')
        move('verifying', {
          to: 'verifying',
          reason: 'fix_reported',
          nextEvent: cmd.nextEvent,
          waitingOn: null,
          escalation: null,
          cancellation: null,
        });
      s.fixReportedAt = { ...s.fixReportedAt, [cmd.problemId]: now };
      emit('problem.updated', { caseId, problemId: cmd.problemId, changed: ['fix_reported'] });
      break;
    case 'record_resolution': {
      const r = cmd.resolution;
      requireOperation(s.case.state === 'verifying', 'Resolution requires verifying');
      requireOperation(
        r.caseId === caseId &&
          r.tenantId === request.tenantId &&
          s.case.problemIds.includes(r.problemId),
        'Resolution outside case',
      );
      requireOperation(!s.resolutions.some((x) => x.id === r.id), 'Resolution already recorded');
      requireOperation(
        r.verifierId === s.problems.find((p) => p.id === r.problemId)?.verifierId,
        'Wrong problem verifier',
      );
      requireOperation(
        request.actor.kind !== 'agent' &&
          !(request.actor.kind === 'service' && request.actor.serviceId !== 'worker'),
        'Agent reports cannot verify a fix',
      );
      if (r.method === 'guest_confirmation')
        requireOperation(s.fixReportedAt?.[r.problemId], 'This problem has no reported fix');
      s.resolutions.push(r);
      if (r.verdict === 'resolved')
        s.problems = s.problems.map((p) =>
          p.id === r.problemId
            ? { ...p, status: 'resolved', resolutionId: r.id, updatedAt: now }
            : p,
        );
      emit('verification.completed', { caseId, problemId: r.problemId, resolution: r });
      if (s.problems.every((p) => p.status !== 'active')) {
        s.case.resolutionId = r.id;
        move('resolved', {
          to: 'resolved',
          reason: 'all_problems_verified',
          nextEvent: null,
          waitingOn: null,
          escalation: null,
          cancellation: null,
        });
      }
      break;
    }
    case 'propose_action': {
      const a = cmd.action;
      requireOperation(
        !isTerminalCaseState(s.case.state) &&
          a.state === 'proposed' &&
          a.proof === null &&
          a.policy === null &&
          a.attempts === 0,
        'Invalid action proposal',
      );
      requireOperation(
        !s.actions.some((x) => x.id === a.id || x.idempotencyKey === a.idempotencyKey),
        'Duplicate action',
      );
      requireOperation(
        a.proposedBy.kind === request.actor.kind &&
          a.proposedBy.id === actorRefOf(request.actor).id,
        'Invalid proposer',
      );
      s.actions.push(a);
      emit('action.proposed', {
        actionId: a.id,
        caseId,
        problemId: a.problemId,
        toolId: a.toolId,
        inputPreview: a.inputPreview,
        automationTier: a.automationTier,
        runId: a.runId,
      });
      break;
    }
    case 'authorize_action': {
      const a = actionOf(cmd.actionId);
      a.policy = cmd.policy;
      a.automationTier = cmd.policy.tier;
      emit('policy.evaluated', { actionId: a.id, caseId, toolId: a.toolId, decision: cmd.policy });
      if (cmd.policy.decision === 'forbidden') {
        changeAction(a, 'rejected');
        emit('action.rejected', {
          actionId: a.id,
          caseId,
          by: 'policy',
          reason: cmd.policy.reason,
          approvalId: null,
        });
        break;
      }
      if (cmd.policy.decision === 'needs_approval') {
        requireOperation(
          cmd.approval && cmd.approval.action.actionId === a.id && cmd.approval.caseId === caseId,
          'Approval card required',
        );
        const card = cmd.approval as z.infer<typeof ApprovalCardSchema>;
        changeAction(a, 'awaiting_approval');
        a.approvalId = card.approvalId;
        s.approvals.push(card);
        emit('approval.required', {
          approvalId: card.approvalId,
          actionId: a.id,
          caseId,
          requiredApprover: card.requiredApprover,
          expiresAt: card.expiresAt,
        });
        if (s.case.state !== 'needs_human')
          move('needs_human', {
            to: 'needs_human',
            reason: 'approval_required',
            nextEvent: {
              kind: 'approval',
              description: 'Review proposed action',
              dueAt: card.expiresAt ?? now,
              followupId: null,
            },
            waitingOn: null,
            escalation: {
              reason: 'policy',
              detail: cmd.policy.reason,
              raisedBy: actorRefOf(request.actor),
              raisedAt: now,
              routeToTeam: s.case.owner.team,
              evidenceIds: a.evidenceIds,
            },
            cancellation: null,
          });
        break;
      }
      requireOperation(
        cmd.policy.tier === 'safe_auto' || cmd.policy.tier === 'auto_notify',
        'Invalid automatic tier',
      );
      changeAction(a, 'authorized');
      emit('action.authorized', {
        actionId: a.id,
        caseId,
        by: 'policy',
        approvalId: null,
        policyVersion: cmd.policy.policyVersion,
      });
      break;
    }
    case 'expire_approval': {
      const card = s.approvals.find((c) => c.approvalId === cmd.approvalId);
      requireOperation(
        card && card.status === 'pending' && card.expiresAt && card.expiresAt <= now,
        'Approval is not due for expiry',
      );
      if (!card) break;
      card.status = 'expired';
      const a = actionOf(card.action.actionId);
      changeAction(a, 'cancelled');
      emit('approval.expired', { approvalId: card.approvalId, actionId: a.id, caseId });
      emit('action.cancelled', {
        actionId: a.id,
        caseId,
        by: 'approval',
        reason: 'approval_expired',
        approvalId: card.approvalId,
      });
      break;
    }
    case 'decide_approval': {
      const card = s.approvals.find((card) => card.approvalId === cmd.approvalId);
      requireOperation(
        card &&
          (card.status === 'pending' ||
            (card.status === 'expired' && cmd.decision !== 'approve')) &&
          (cmd.decision !== 'approve' || !card.expiresAt || card.expiresAt > now),
        'Approval is missing, decided or expired',
      );
      if (!card || request.actor.kind !== 'staff')
        throw new OperationsError('forbidden', 'Staff approval required');
      const a = actionOf(card.action.actionId);
      if (cmd.decision === 'approve' && card.requiredApprover.kind === 'finops_and_senior') {
        const actor = request.actor;
        requireOperation(
          !s.approvalVotes.some(
            (v) => v.approvalId === card.approvalId && v.staffId === actor.staffId,
          ),
          'Four-eyes approval requires a different person',
        );
        const coverage =
          actor.team === 'finops' &&
          !s.approvalVotes.some((v) => v.approvalId === card.approvalId && v.coverage === 'finops')
            ? 'finops'
            : actor.roles.includes('senior')
              ? 'senior'
              : null;
        requireOperation(coverage, 'FinOps or senior approval required');
        s.approvalVotes.push({
          approvalId: card.approvalId,
          staffId: actor.staffId,
          coverage: coverage as 'finops' | 'senior',
          at: now,
        });
        const votes = s.approvalVotes.filter((v) => v.approvalId === card.approvalId);
        if (
          !votes.some((v) => v.coverage === 'finops') ||
          !votes.some((v) => v.coverage === 'senior')
        ) {
          emit('approval.vote_recorded', {
            approvalId: card.approvalId,
            actionId: a.id,
            caseId,
            coverage,
            staffId: actor.staffId,
          });
          break;
        }
      }
      card.status =
        cmd.decision === 'approve'
          ? 'approved'
          : cmd.decision === 'reject'
            ? 'rejected'
            : 'taken_over';
      emit('approval.decided', {
        approvalId: card.approvalId,
        actionId: a.id,
        caseId,
        outcome: card.status,
        decidedBy: request.actor.staffId,
        note: cmd.note,
        modifiedInput: null,
      });
      if (cmd.decision === 'approve') {
        changeAction(a, 'authorized');
        emit('action.authorized', {
          actionId: a.id,
          caseId,
          by: 'approval',
          approvalId: card.approvalId,
          policyVersion: card.policy.policyVersion,
        });
      } else {
        if (a.state !== 'cancelled')
          changeAction(a, cmd.decision === 'reject' ? 'rejected' : 'cancelled');
        if (cmd.decision === 'take_over') s.case.agentMode = 'paused';
        emit(cmd.decision === 'reject' ? 'action.rejected' : 'action.cancelled', {
          actionId: a.id,
          caseId,
          by: 'approval',
          reason: cmd.note ?? cmd.decision,
          approvalId: card.approvalId,
        });
      }
      break;
    }
    case 'start_action': {
      const a = actionOf(cmd.actionId);
      requireOperation(
        a.automationTier !== 'human_only',
        'Human-only actions cannot be run by a worker',
      );
      // Unknown attempts require provider reconciliation, never blind retries.
      requireOperation(
        a.state === 'authorized' ||
          (a.state === 'failed' && cmd.retryAuthorized === true) ||
          (a.state === 'executing' && cmd.continuingAttempt === true),
        'Only an authorized action or explicitly authorized failed retry may start',
      );
      if (a.state !== 'executing') changeAction(a, 'executing');
      a.failure = null;
      a.attempts++;
      a.lastExecutionId = cmd.executionId;
      s.executionAttempts = {
        ...s.executionAttempts,
        [a.id]: { adapterId: cmd.adapterId, adapterMode: cmd.adapterMode },
      };
      emit('action.execution_started', {
        actionId: a.id,
        caseId,
        executionId: cmd.executionId,
        attempt: a.attempts,
        adapterId: cmd.adapterId,
        adapterMode: cmd.adapterMode,
        idempotencyKey: a.idempotencyKey,
        jobId: null,
      });
      break;
    }
    case 'pending_action': {
      const a = actionOf(cmd.actionId);
      const attempt = s.executionAttempts?.[a.id];
      requireOperation(
        cmd.receipt.status === 'accepted' &&
          attempt?.adapterId === cmd.receipt.adapterId &&
          attempt.adapterMode === cmd.receipt.adapterMode,
        'Pending receipt must match the execution adapter',
      );
      changeAction(a, 'provider_pending');
      finishExecution();
      emit('action.provider_pending', {
        actionId: a.id,
        caseId,
        executionId: a.lastExecutionId,
        receipt: cmd.receipt,
      });
      break;
    }
    case 'confirm_action': {
      const a = actionOf(cmd.actionId);
      if (cmd.proof.kind === 'human_assertion')
        requireOperation(
          request.actor.kind === 'staff' &&
            cmd.proof.assertion.assertedBy === request.actor.staffId,
          'Only authenticated staff may assert an effect',
        );
      else {
        const attempt = s.executionAttempts?.[a.id];
        requireOperation(
          attempt &&
            attempt.adapterId === cmd.proof.receipt.adapterId &&
            attempt.adapterMode === cmd.proof.receipt.adapterMode,
          'Receipt does not match execution adapter',
        );
        requireOperation(
          cmd.proof.receipt.status === 'completed',
          'Accepted or rejected receipt is not a completed effect',
        );
      }
      // A typed manual assertion has no adapter attempt/execution id (ADR 0003).
      if (cmd.proof.kind === 'human_assertion' && a.state === 'authorized')
        changeAction(a, 'executing');
      changeAction(a, 'confirmed');
      a.proof = cmd.proof;
      finishExecution();
      emit('action.execution_confirmed', {
        actionId: a.id,
        caseId,
        executionId: a.lastExecutionId,
        proof: cmd.proof,
      });
      if (
        cmd.proof.kind === 'receipt' &&
        ['comms.send_guest_message', 'comms.share_self_help_tip'].includes(a.toolId) &&
        typeof a.input.reservationId === 'string' &&
        ['sms', 'whatsapp', 'email', 'ota_message'].includes(String(a.input.channel))
      ) {
        const channel = a.input.channel;
        emit('guest.notified', {
          caseId,
          reservationId: a.input.reservationId as string,
          channel: channel as 'sms' | 'whatsapp' | 'email' | 'ota_message',
          receipt: cmd.proof.receipt,
        });
      }
      break;
    }
    case 'cancel_action': {
      const a = actionOf(cmd.actionId);
      requireOperation(
        ['proposed', 'awaiting_approval', 'authorized', 'failed'].includes(a.state),
        'An executing or uncertain action cannot be cancelled',
      );
      changeAction(a, 'cancelled');
      const card = s.approvals.find((c) => c.approvalId === a.approvalId);
      if (card?.status === 'pending') card.status = 'cancelled';
      emit('action.cancelled', { actionId: a.id, caseId, reason: cmd.reason });
      break;
    }
    case 'fail_action': {
      const a = actionOf(cmd.actionId);
      changeAction(a, 'failed');
      a.failure = cmd.failure;
      finishExecution();
      emit('action.execution_failed', {
        actionId: a.id,
        caseId,
        executionId: a.lastExecutionId,
        failure: cmd.failure,
        receipt: null,
        willRetry: false,
      });
      break;
    }
    case 'unknown_action': {
      const a = actionOf(cmd.actionId);
      changeAction(a, 'unknown');
      finishExecution();
      emit('action.execution_unknown', {
        actionId: a.id,
        caseId,
        executionId: a.lastExecutionId,
        reason: cmd.reason,
        reconcileAt: null,
      });
      break;
    }
    case 'set_next_event':
      requireOperation(
        request.actor.kind === 'system',
        'Only the scheduler updates expected events',
      );
      s.case.nextEvent = cmd.nextEvent;
      emit('case.updated', { caseId, changed: ['nextEvent'] });
      break;
    case 'assign_followup': {
      requireOperation(request.actor.kind === 'system', 'Only the scheduler assigns reminders');
      const previous = { ...s.case.owner };
      s.case.owner.assigneeStaffId = cmd.staffId;
      emit('case.assigned', { caseId, owner: s.case.owner, previous });
      break;
    }
    case 'claim': {
      const actor = request.actor;
      if (actor.kind !== 'staff') throw new OperationsError('forbidden', 'Only staff claim cases');
      if (isTerminalCaseState(s.case.state))
        throw new OperationsError('invalid_transition', `A ${s.case.state} case cannot be claimed`);
      const holder = s.case.owner.assigneeStaffId;
      if (holder && holder !== actor.staffId)
        throw new OperationsError('invalid_transition', 'Case is assigned to someone else');
      const previous = { ...s.case.owner };
      s.case.owner = { ...s.case.owner, assigneeStaffId: actor.staffId };
      emit('case.assigned', { caseId, owner: s.case.owner, previous });
      break;
    }
    case 'release': {
      const actor = request.actor;
      if (actor.kind !== 'staff')
        throw new OperationsError('forbidden', 'Only staff release cases');
      const holder = s.case.owner.assigneeStaffId;
      if (!holder) throw new OperationsError('invalid_transition', 'Case has no assignee');
      if (
        holder !== actor.staffId &&
        !actor.roles.some((r) => ['senior', 'manager', 'admin'].includes(r))
      )
        throw new OperationsError('forbidden', 'Only the assignee or a senior releases a case');
      s.case.owner = { ...s.case.owner, assigneeStaffId: null };
      emit('case.released', { caseId, previousAssigneeStaffId: holder, reason: cmd.reason });
      break;
    }
    case 'set_agent_mode': {
      if (request.actor.kind !== 'staff')
        throw new OperationsError('forbidden', 'Only staff change the agent mode');
      const from = s.case.agentMode;
      if (from === cmd.mode)
        throw new OperationsError('invalid_transition', `Agent mode is already ${from}`);
      s.case.agentMode = cmd.mode;
      emit('case.agent_mode_changed', { caseId, from, to: cmd.mode, reason: cmd.reason });
      break;
    }
    case 'add_note':
      requireOperation(
        cmd.note.caseId === caseId &&
          cmd.note.author.kind === request.actor.kind &&
          cmd.note.author.id === actorRefOf(request.actor).id,
        'Invalid note author',
      );
      s.notes.push(cmd.note);
      emit('case.note_added', { caseId, note: cmd.note });
      break;
  }
  return emitted;
};

export const evolveCase = (
  previous: OperationsSnapshot | null,
  record: OperationsEvent,
): OperationsSnapshot => {
  const parsed = OperationsEventSchema.parse(record);
  requireOperation(
    parsed.event.seq === (previous?.case.version ?? 0) + 1,
    'Non-contiguous event stream',
  );
  requireOperation(
    parsed.event.streamId === parsed.snapshot.case.id &&
      parsed.event.tenantId === parsed.snapshot.case.tenantId &&
      parsed.event.seq === parsed.snapshot.case.version,
    'Event/snapshot identity mismatch',
  );
  if (previous)
    requireOperation(
      previous.case.id === parsed.snapshot.case.id &&
        previous.case.tenantId === parsed.snapshot.case.tenantId,
      'Mixed streams',
    );
  assertSnapshot(parsed.snapshot);
  return parsed.snapshot;
};
export const replayCase = (events: readonly OperationsEvent[]): OperationsSnapshot | null =>
  events.reduce<OperationsSnapshot | null>(evolveCase, null);
