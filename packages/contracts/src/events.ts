import { z } from 'zod';
import type { ActionStateSchema } from './action-state.js';
import { ActorRefSchema, GuestVerificationSchema } from './actor.js';
import { AgentModeSchema, CaseStateSchema, WaitingOnSchema } from './case-state.js';
import {
  ApproverRequirementSchema,
  ExecutionFailureSchema,
  PolicyDecisionSchema,
} from './entities/action.js';
import { AgentRunPurposeSchema, ResolutionSchema } from './entities/agent.js';
import {
  CaseNoteSchema,
  CaseOwnerSchema,
  FollowupSchema,
  IncidentSchema,
  LinkExplanationSchema,
  NextEventSchema,
  PendingHandoverSchema,
  PrioritySchema,
  ProblemFingerprintSchema,
  SubticketSchema,
} from './entities/case.js';
import {
  ConversationChannelSchema,
  ConversationScopeSchema,
  DeliveryEventSchema,
  GuestSignalSchema,
  TurnSpeakerSchema,
} from './entities/conversation.js';
import { EvidenceLinkSchema } from './entities/evidence.js';
import { EscalationReasonSchema, EscalationSchema } from './escalation.js';
import { eventEnvelopeFields, hasMatchingEventId } from './event-envelope.js';
import {
  ActionIdSchema,
  AdapterIdSchema,
  ApprovalIdSchema,
  AttachmentIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  CorrelationIdSchema,
  EventIdSchema,
  FeedbackIdSchema,
  FollowupIdSchema,
  HandoffIdSchema,
  IdempotencyKeySchema,
  IncidentIdSchema,
  JobIdSchema,
  ProblemIdSchema,
  ReservationIdSchema,
  ResolutionIdSchema,
  RunIdSchema,
  StaffIdSchema,
  SubticketIdSchema,
  TeamIdSchema,
  TenantIdSchema,
  ToolExecutionIdSchema,
  ToolIdSchema,
  TurnIdSchema,
} from './ids.js';
import { JsonObjectSchema, UtcTimestampSchema } from './primitives.js';
import { component } from './registry.js';
import { AdapterModeSchema } from './runtime.js';
import {
  AutomationTierSchema,
  ExecutionProofSchema,
  RejectedToolReceiptSchema,
  SuccessfulToolReceiptSchema,
  ToolReceiptSchema,
} from './tools.js';

/**
 * Domain event catalogue (A-008, ADR 0003). Events are immutable, append-only, hash-chained
 * (evidence layer) and are the case timeline. Names are `<aggregate>.<past_tense_fact>`.
 * Adding an event type is additive; changing a payload needs a new schemaVersion.
 */

/** Pascal component name of an event type: "action.execution_confirmed" → ActionExecutionConfirmedEvent. */
export const eventComponentName = (type: string): string =>
  `${type
    .split(/[._]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')}Event`;

const domainEvent = <T extends string, D extends z.ZodRawShape>(type: T, data: D, doc: string) =>
  component(
    eventComponentName(type),
    z
      .object({
        ...eventEnvelopeFields(type, EventIdSchema),
        schemaVersion: z.literal(1),
        occurredAt: UtcTimestampSchema,
        tenantId: TenantIdSchema,
        streamId: z
          .string()
          .min(1)
          .max(100)
          .describe('Aggregate stream, e.g. a case or conversation id.'),
        seq: z.number().int().min(1).describe('Position within the stream.'),
        actor: ActorRefSchema,
        correlationId: CorrelationIdSchema,
        causationId: EventIdSchema.nullable().describe('Event that caused this one, if any.'),
        data: z.object(data),
      })
      .refine(hasMatchingEventId, { path: ['eventId'], message: 'eventId must equal id' }),
    doc,
  );

const LinkRefSchema = z.object({
  kind: z.enum(['conversation', 'problem', 'incident']),
  id: z.string().min(1).max(100),
});

// --- conversations (intake) ---------------------------------------------------------------
export const ConversationStartedEventSchema = domainEvent(
  'conversation.started',
  {
    conversationId: ConversationIdSchema,
    channel: ConversationChannelSchema,
    scope: ConversationScopeSchema,
  },
  'A conversation was opened; scope derived centrally.',
);

export const ConversationIdentityVerifiedEventSchema = domainEvent(
  'conversation.identity_verified',
  {
    conversationId: ConversationIdSchema,
    verification: GuestVerificationSchema,
    reservationId: ReservationIdSchema,
  },
  'The caller proved they belong to a reservation (V-008).',
);

export const ConversationHandoffRequestedEventSchema = domainEvent(
  'conversation.handoff_requested',
  {
    conversationId: ConversationIdSchema,
    handoffId: HandoffIdSchema,
    reason: EscalationReasonSchema,
    caseId: CaseIdSchema.nullable(),
  },
  'A human handoff/callback was requested for a conversation.',
);

export const ConversationEndedEventSchema = domainEvent(
  'conversation.ended',
  {
    conversationId: ConversationIdSchema,
    reason: z.string().max(64),
    lastTurnId: TurnIdSchema.nullable(),
  },
  'A conversation ended. Ending a call never resolves a case.',
);

export const TurnAcceptedEventSchema = domainEvent(
  'turn.accepted',
  {
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    revision: z.number().int().min(1),
    speaker: TurnSpeakerSchema,
    final: z.boolean(),
    supersedesRevision: z.number().int().min(1).nullable(),
    signal: GuestSignalSchema.nullable(),
  },
  'A turn (revision) was durably stored. Emitted once per turn revision; replays are not events.',
);

export const TurnDeliveryRecordedEventSchema = domainEvent(
  'turn.delivery_recorded',
  { conversationId: ConversationIdSchema, delivery: DeliveryEventSchema },
  'Playback state of an assistant utterance (generated ≠ heard).',
);

export const AttachmentAddedEventSchema = domainEvent(
  'attachment.added',
  {
    attachmentId: AttachmentIdSchema,
    conversationId: ConversationIdSchema.nullable(),
    caseId: CaseIdSchema.nullable(),
    purpose: z.string().max(64),
    mediaType: z.string().max(100),
  },
  'An attachment finished upload and scanning.',
);

// --- agent runs (intelligence) --------------------------------------------------------------
export const RunStartedEventSchema = domainEvent(
  'run.started',
  {
    runId: RunIdSchema,
    purpose: AgentRunPurposeSchema,
    caseId: CaseIdSchema.nullable(),
    conversationId: ConversationIdSchema.nullable(),
    plannerId: z.string().max(100),
  },
  'The central planner started a run.',
);

export const RunCompletedEventSchema = domainEvent(
  'run.completed',
  {
    runId: RunIdSchema,
    caseId: CaseIdSchema.nullable(),
    summary: z.string().max(2000).nullable(),
    proposedActionIds: z.array(ActionIdSchema),
    confidence: z.number().min(0).max(1).nullable(),
    degraded: z.boolean(),
  },
  'A planner run finished (its proposals follow as action.proposed).',
);

export const RunFailedEventSchema = domainEvent(
  'run.failed',
  {
    runId: RunIdSchema,
    caseId: CaseIdSchema.nullable(),
    error: z.object({ code: z.string().max(100), message: z.string().max(1000) }),
    degraded: z.boolean(),
  },
  'A planner run failed (provider outage → degraded fallback or handoff).',
);

// --- problems / cases / incidents (operations) ----------------------------------------------
export const ProblemOpenedEventSchema = domainEvent(
  'problem.opened',
  {
    problemId: ProblemIdSchema,
    caseId: CaseIdSchema,
    title: z.string().max(200),
    fingerprint: ProblemFingerprintSchema,
  },
  'A new problem instance was recognised.',
);

export const ProblemUpdatedEventSchema = domainEvent(
  'problem.updated',
  { problemId: ProblemIdSchema, caseId: CaseIdSchema, changed: z.array(z.string().max(100)) },
  'New facts about an existing problem (the same instance; nothing is overwritten silently).',
);

export const ProblemMovedEventSchema = domainEvent(
  'problem.moved',
  {
    problemId: ProblemIdSchema,
    fromCaseId: CaseIdSchema,
    toCaseId: CaseIdSchema,
    explanation: LinkExplanationSchema,
  },
  'A problem was moved to another (or a new) case (split/merge, A-016).',
);

export const ProblemMarkedDuplicateEventSchema = domainEvent(
  'problem.marked_duplicate',
  {
    problemId: ProblemIdSchema,
    duplicateOfProblemId: ProblemIdSchema,
    explanation: LinkExplanationSchema,
  },
  'A problem turned out to be the same instance as another.',
);

export const ProblemResolvedEventSchema = domainEvent(
  'problem.resolved',
  { problemId: ProblemIdSchema, caseId: CaseIdSchema, resolutionId: ResolutionIdSchema },
  'A problem was verified resolved.',
);

export const CaseOpenedEventSchema = domainEvent(
  'case.opened',
  {
    caseId: CaseIdSchema,
    primaryProblemId: ProblemIdSchema,
    title: z.string().max(200),
    priority: PrioritySchema,
    owner: CaseOwnerSchema,
  },
  'A case was opened around a problem.',
);

export const CaseStateChangedEventSchema = domainEvent(
  'case.state_changed',
  {
    caseId: CaseIdSchema,
    from: CaseStateSchema,
    to: CaseStateSchema,
    reason: z
      .string()
      .min(1)
      .max(100)
      .describe('Machine code, e.g. plan_ready, approval_required.'),
    escalation: EscalationSchema.nullable(),
    waitingOn: WaitingOnSchema.nullable(),
    nextEvent: NextEventSchema.nullable(),
  },
  'A transition of the case state machine (A-012). Only valid CASE_TRANSITIONS are recorded.',
);

export const CaseLinkedEventSchema = domainEvent(
  'case.linked',
  { caseId: CaseIdSchema, link: LinkRefSchema, explanation: LinkExplanationSchema.nullable() },
  'A conversation, problem or incident was linked to the case.',
);

export const CaseUnlinkedEventSchema = domainEvent(
  'case.unlinked',
  { caseId: CaseIdSchema, link: LinkRefSchema, explanation: LinkExplanationSchema },
  'A link was removed, with explanation.',
);

export const CaseUpdatedEventSchema = domainEvent(
  'case.updated',
  { caseId: CaseIdSchema, changed: z.array(z.string().max(100)) },
  'Case attributes changed (title, priority, scope, SLA).',
);

export const CaseAssignedEventSchema = domainEvent(
  'case.assigned',
  { caseId: CaseIdSchema, owner: CaseOwnerSchema, previous: CaseOwnerSchema },
  'Ownership changed (claim / accepted handover).',
);

export const CaseReleasedEventSchema = domainEvent(
  'case.released',
  {
    caseId: CaseIdSchema,
    previousAssigneeStaffId: StaffIdSchema,
    reason: z.string().max(1000).nullable(),
  },
  'The assignee released the case back to the team.',
);

export const CaseHandoverRequestedEventSchema = domainEvent(
  'case.handover_requested',
  { caseId: CaseIdSchema, handover: PendingHandoverSchema },
  'Handover to another team requested.',
);

export const CaseHandoverAcceptedEventSchema = domainEvent(
  'case.handover_accepted',
  { caseId: CaseIdSchema, toTeam: TeamIdSchema, toStaffId: StaffIdSchema.nullable() },
  'The receiving team accepted the handover.',
);

export const CaseHandoverDeclinedEventSchema = domainEvent(
  'case.handover_declined',
  { caseId: CaseIdSchema, toTeam: TeamIdSchema, reason: z.string().max(1000) },
  'The receiving team declined the handover.',
);

export const CaseNoteAddedEventSchema = domainEvent(
  'case.note_added',
  { caseId: CaseIdSchema, note: CaseNoteSchema },
  'Internal note (staff audience only).',
);

export const CaseAgentModeChangedEventSchema = domainEvent(
  'case.agent_mode_changed',
  {
    caseId: CaseIdSchema,
    from: AgentModeSchema,
    to: AgentModeSchema,
    reason: z.string().max(1000).nullable(),
  },
  'A human paused/resumed the agent on this case (take-over, S-010).',
);

export const SubticketOpenedEventSchema = domainEvent(
  'subticket.opened',
  { caseId: CaseIdSchema, subticket: SubticketSchema },
  'Work for one team was opened inside a case.',
);

export const SubticketStatusChangedEventSchema = domainEvent(
  'subticket.status_changed',
  {
    caseId: CaseIdSchema,
    subticketId: SubticketIdSchema,
    from: SubticketSchema.shape.status,
    to: SubticketSchema.shape.status,
    outcome: z.string().max(2000).nullable(),
  },
  'Subticket progressed / completed / was cancelled.',
);

export const FollowupScheduledEventSchema = domainEvent(
  'followup.scheduled',
  { caseId: CaseIdSchema, followup: FollowupSchema },
  'A durable follow-up was scheduled (A-017).',
);

export const FollowupFiredEventSchema = domainEvent(
  'followup.fired',
  { caseId: CaseIdSchema, followupId: FollowupIdSchema },
  'A follow-up became due and was handed to the planner.',
);

export const FollowupCancelledEventSchema = domainEvent(
  'followup.cancelled',
  { caseId: CaseIdSchema, followupId: FollowupIdSchema, reason: z.string().max(1000).nullable() },
  'A follow-up was cancelled.',
);

export const IncidentOpenedEventSchema = domainEvent(
  'incident.opened',
  { incidentId: IncidentIdSchema, title: z.string().max(200), scope: IncidentSchema.shape.scope },
  'A shared-cause incident was opened.',
);

export const IncidentCaseLinkedEventSchema = domainEvent(
  'incident.case_linked',
  { incidentId: IncidentIdSchema, caseId: CaseIdSchema, explanation: LinkExplanationSchema },
  'A case was linked to an incident, with explanation (A-016).',
);

export const IncidentCaseUnlinkedEventSchema = domainEvent(
  'incident.case_unlinked',
  { incidentId: IncidentIdSchema, caseId: CaseIdSchema, explanation: LinkExplanationSchema },
  'A case was unlinked from an incident, with explanation (A-016).',
);

export const IncidentStatusChangedEventSchema = domainEvent(
  'incident.status_changed',
  {
    incidentId: IncidentIdSchema,
    from: IncidentSchema.shape.status,
    to: IncidentSchema.shape.status,
  },
  'Incident status changed.',
);

// --- policy / actions / approvals -----------------------------------------------------------
export const PolicyEvaluatedEventSchema = domainEvent(
  'policy.evaluated',
  {
    actionId: ActionIdSchema.nullable(),
    caseId: CaseIdSchema.nullable(),
    toolId: ToolIdSchema,
    decision: PolicyDecisionSchema,
  },
  'Every policy decision is an event, including denials (A-006).',
);

export const ActionProposedEventSchema = domainEvent(
  'action.proposed',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema.nullable(),
    toolId: ToolIdSchema,
    inputPreview: z.string().max(1000),
    automationTier: AutomationTierSchema,
    runId: RunIdSchema.nullable(),
  },
  'The planner or a staff member proposed a tool call.',
);

export const ActionAuthorizedEventSchema = domainEvent(
  'action.authorized',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    by: z.enum(['policy', 'approval']),
    approvalId: ApprovalIdSchema.nullable(),
    policyVersion: z.string().max(64),
  },
  'Policy (auto tier) or an approval authorized the action; a durable job is enqueued.',
);

export const ActionRejectedEventSchema = domainEvent(
  'action.rejected',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    by: z.enum(['policy', 'approval', 'staff']),
    reason: z.string().max(1000),
    approvalId: ApprovalIdSchema.nullable(),
  },
  'Policy forbade it or a human rejected it.',
);

export const ActionExecutionStartedEventSchema = domainEvent(
  'action.execution_started',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    executionId: ToolExecutionIdSchema,
    attempt: z.number().int().min(1),
    adapterId: AdapterIdSchema,
    adapterMode: AdapterModeSchema,
    idempotencyKey: IdempotencyKeySchema,
    jobId: JobIdSchema.nullable(),
  },
  'A job sent the request to an adapter. NOT a success claim.',
);

export const ActionExecutionConfirmedEventSchema = domainEvent(
  'action.execution_confirmed',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    executionId: ToolExecutionIdSchema.nullable().describe('null for a pure human assertion.'),
    proof: ExecutionProofSchema,
  },
  'The effect is proven by an adapter receipt or an explicit human assertion.',
);

export const ActionExecutionFailedEventSchema = domainEvent(
  'action.execution_failed',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    executionId: ToolExecutionIdSchema,
    failure: ExecutionFailureSchema,
    receipt: RejectedToolReceiptSchema.nullable().describe(
      'The provider refusal, if any; null when the call failed before a provider answered.',
    ),
    willRetry: z.boolean(),
  },
  'The provider refused or the call failed before any effect.',
);

export const ActionProviderPendingEventSchema = domainEvent(
  'action.provider_pending',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    executionId: ToolExecutionIdSchema,
    receipt: ToolReceiptSchema,
  },
  'Provider accepted the request; wait for its callback before confirming the effect.',
);

export const ActionExecutionUnknownEventSchema = domainEvent(
  'action.execution_unknown',
  {
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    executionId: ToolExecutionIdSchema,
    reason: z.enum(['timeout', 'connection_lost', 'ambiguous_response', 'provider_pending']),
    reconcileAt: UtcTimestampSchema.nullable(),
  },
  'The request may have had an effect; reconcile with the provider before any retry (A-011).',
);

export const ActionCancelledEventSchema = domainEvent(
  'action.cancelled',
  { actionId: ActionIdSchema, caseId: CaseIdSchema, reason: z.string().max(1000) },
  'The action was withdrawn before (successful) execution.',
);

export const ApprovalRequiredEventSchema = domainEvent(
  'approval.required',
  {
    approvalId: ApprovalIdSchema,
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    requiredApprover: ApproverRequirementSchema,
    expiresAt: UtcTimestampSchema.nullable(),
  },
  'A human approval is needed; the case enters needs_human (A-019).',
);

export const ApprovalDecidedEventSchema = domainEvent(
  'approval.decided',
  {
    approvalId: ApprovalIdSchema,
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    outcome: z.enum(['approved', 'modified', 'rejected', 'taken_over']),
    decidedBy: StaffIdSchema,
    note: z.string().max(2000).nullable(),
    modifiedInput: JsonObjectSchema.nullable(),
  },
  'An approver decided. Audited with the approver identity.',
);

export const ApprovalVoteRecordedEventSchema = domainEvent(
  'approval.vote_recorded',
  {
    approvalId: ApprovalIdSchema,
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    staffId: StaffIdSchema,
    coverage: z.enum(['finops', 'senior']),
  },
  'One four-eyes vote was recorded; approval remains pending.',
);

export const ApprovalExpiredEventSchema = domainEvent(
  'approval.expired',
  { approvalId: ApprovalIdSchema, actionId: ActionIdSchema, caseId: CaseIdSchema },
  'Nobody decided in time; the action is cancelled and the planner re-plans.',
);

export const HandoffRequiredEventSchema = domainEvent(
  'handoff.required',
  {
    caseId: CaseIdSchema.nullable(),
    conversationId: ConversationIdSchema.nullable(),
    handoffId: HandoffIdSchema.nullable(),
    escalation: EscalationSchema,
  },
  'Work needs a human, with a machine-readable reason (A-020).',
);

// --- verification / outcomes / learning -----------------------------------------------------
export const VerificationCompletedEventSchema = domainEvent(
  'verification.completed',
  { caseId: CaseIdSchema, problemId: ProblemIdSchema, resolution: ResolutionSchema },
  'The problem-type verifier (or a human override) recorded an outcome (A-021).',
);

export const GuestNotifiedEventSchema = domainEvent(
  'guest.notified',
  {
    caseId: CaseIdSchema,
    reservationId: ReservationIdSchema,
    channel: ConversationChannelSchema,
    receipt: SuccessfulToolReceiptSchema,
  },
  'A guest message was delivered by a channel adapter (only with a receipt; A-021, G-008).',
);

export const EvidenceLinkedEventSchema = domainEvent(
  'evidence.linked',
  { link: EvidenceLinkSchema },
  'Evidence was attached to a case/problem/action/claim.',
);

export const FeedbackRecordedEventSchema = domainEvent(
  'feedback.recorded',
  {
    feedbackId: FeedbackIdSchema,
    caseId: CaseIdSchema.nullable(),
    runId: RunIdSchema.nullable(),
    targetKind: z.string().max(64),
    category: z.string().max(64),
  },
  'Staff correction recorded (D-015). Never changes authorization (A-023).',
);

export const DOMAIN_EVENTS = [
  ConversationStartedEventSchema,
  ConversationIdentityVerifiedEventSchema,
  ConversationHandoffRequestedEventSchema,
  ConversationEndedEventSchema,
  TurnAcceptedEventSchema,
  TurnDeliveryRecordedEventSchema,
  AttachmentAddedEventSchema,
  RunStartedEventSchema,
  RunCompletedEventSchema,
  RunFailedEventSchema,
  ProblemOpenedEventSchema,
  ProblemUpdatedEventSchema,
  ProblemMovedEventSchema,
  ProblemMarkedDuplicateEventSchema,
  ProblemResolvedEventSchema,
  CaseOpenedEventSchema,
  CaseStateChangedEventSchema,
  CaseLinkedEventSchema,
  CaseUnlinkedEventSchema,
  CaseUpdatedEventSchema,
  CaseAssignedEventSchema,
  CaseReleasedEventSchema,
  CaseHandoverRequestedEventSchema,
  CaseHandoverAcceptedEventSchema,
  CaseHandoverDeclinedEventSchema,
  CaseNoteAddedEventSchema,
  CaseAgentModeChangedEventSchema,
  SubticketOpenedEventSchema,
  SubticketStatusChangedEventSchema,
  FollowupScheduledEventSchema,
  FollowupFiredEventSchema,
  FollowupCancelledEventSchema,
  IncidentOpenedEventSchema,
  IncidentCaseLinkedEventSchema,
  IncidentCaseUnlinkedEventSchema,
  IncidentStatusChangedEventSchema,
  PolicyEvaluatedEventSchema,
  ActionProposedEventSchema,
  ActionAuthorizedEventSchema,
  ActionRejectedEventSchema,
  ActionExecutionStartedEventSchema,
  ActionExecutionConfirmedEventSchema,
  ActionExecutionFailedEventSchema,
  ActionExecutionUnknownEventSchema,
  ActionProviderPendingEventSchema,
  ActionCancelledEventSchema,
  ApprovalRequiredEventSchema,
  ApprovalDecidedEventSchema,
  ApprovalVoteRecordedEventSchema,
  ApprovalExpiredEventSchema,
  HandoffRequiredEventSchema,
  VerificationCompletedEventSchema,
  GuestNotifiedEventSchema,
  EvidenceLinkedEventSchema,
  FeedbackRecordedEventSchema,
] as const;

type DomainEventVariant = (typeof DOMAIN_EVENTS)[number];

export const DomainEventSchema = component(
  'DomainEvent',
  z.discriminatedUnion('type', [...DOMAIN_EVENTS] as unknown as [
    DomainEventVariant,
    ...DomainEventVariant[],
  ]),
  'Any domain event (discriminated by type).',
);
export type DomainEvent = z.infer<typeof DomainEventSchema>;
export type DomainEventType = DomainEvent['type'];

export const DOMAIN_EVENT_TYPES = DOMAIN_EVENTS.map(
  (s) => s.shape.type.value,
) as readonly DomainEventType[];

export const DomainEventTypeSchema = component(
  'DomainEventType',
  z.enum(DOMAIN_EVENT_TYPES as unknown as [DomainEventType, ...DomainEventType[]]),
  'Every domain event type.',
);

/** Type of a single event variant, e.g. EventOf<'action.execution_confirmed'>. */
export type EventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;

/** Action lifecycle state implied by each action.* event (for projectors and tests). */
export const ACTION_EVENT_STATE: Readonly<Record<string, z.infer<typeof ActionStateSchema>>> = {
  'action.proposed': 'proposed',
  'approval.required': 'awaiting_approval',
  'action.authorized': 'authorized',
  'action.rejected': 'rejected',
  'action.execution_started': 'executing',
  'action.execution_confirmed': 'confirmed',
  'action.execution_failed': 'failed',
  'action.execution_unknown': 'unknown',
  'action.provider_pending': 'provider_pending',
  'action.cancelled': 'cancelled',
};
