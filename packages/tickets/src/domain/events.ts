import { z } from 'zod';
import { DecisionSchema, ProposalSchema } from './agent.js';
import {
  ActionSchema,
  ActorRefSchema,
  AffectedReservationSchema,
  ApprovalSchema,
  CaseOriginSchema,
  CaseRefsSchema,
  ConsentChannelSchema,
  ExternalReportSchema,
  GuestFactsSchema,
  GuestNoticeSchema,
  MoneySchema,
  OwnerConsentSchema,
  OwnerReplySchema,
  ReservationChangeSchema,
  SubticketBlockerSchema,
  SubticketSchema,
  WarningSchema,
} from './case.js';
import { ApproverSchema, IsoSchema } from './common.js';
import {
  ActionTypeSchema,
  CaseStatusSchema,
  CategorySchema,
  EventSourceSchema,
  PrioritySchema,
  RootTicketKindSchema,
  ScopeSchema,
  SubticketStatusSchema,
  TeamIdSchema,
  WaitingReasonSchema,
} from './enums.js';
import { NotificationAttemptSchema } from './staff-case.js';
import {
  ChildRefSchema,
  NextActorSchema,
  ParentSummarySchema,
  PendingHandoverSchema,
} from './tree.js';

/**
 * CaseEvent: the audit log and the timeline. Every state change of a case is one of these.
 * Events are facts in the past tense and are never changed after they are written.
 */
const envelope = {
  /** `${caseId}:${seq}`: unique and deterministic. */
  eventId: z.string(),
  caseId: z.string(),
  /** 1-based position in the case's stream. */
  seq: z.number().int().positive(),
  /** Actor type is derived from source (actorTypeOf): staff, guest, agent (bot), system, external. */
  source: EventSourceSchema,
  actorId: z.string().nullable(),
  /** Auth session (staff) or guest token id; null for system and bots. */
  sessionId: z.string().nullable(),
  /** True only when the acting staff session passed TOTP 2FA. */
  mfaVerified: z.boolean(),
  /** For agent/system actions that a human approved: that human's staffId. */
  approvedBy: z.string().nullable(),
  occurredAt: IsoSchema,
  /** Set by tick(): the timer that produced this event fires only once. */
  timerKey: z.string().nullable(),
};

const ev = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), payload });

export const PolicySubjectSchema = z.enum([
  'propose_action',
  'approve_action',
  'reject_action',
  'execute_action',
  'request_owner_consent',
  'record_owner_reply',
  'override_owner_consent',
  'complete_subticket',
  'start_subticket',
  'block_subticket',
  'change_priority',
  'apply_priority',
  'claim_ticket',
  'release_ticket',
  'hand_over',
  'accept_handover',
  'decline_handover',
  'record_decision',
  'release_backup_code',
  'command',
]);

export const CaseEventSchema = z.discriminatedUnion('type', [
  ev(
    'CaseOpened',
    z.object({
      ticketKind: RootTicketKindSchema,
      title: z.string(),
      category: CategorySchema,
      priority: PrioritySchema,
      scope: ScopeSchema,
      refs: CaseRefsSchema,
      affectedReservations: z.array(AffectedReservationSchema),
      owningTeam: TeamIdSchema,
      guestOwnerTeam: TeamIdSchema.nullable(),
      guestVisibility: z.enum(['always', 'after_notice']),
      linkedConversationIds: z.array(z.string()),
      dueAt: IsoSchema.nullable(),
      isBuildingEmergency: z.boolean(),
      origin: CaseOriginSchema,
      facts: GuestFactsSchema.nullable(),
      extractionId: z.string().nullable(),
      waitingReason: WaitingReasonSchema.nullable(),
      expectedResolutionAt: IsoSchema.nullable(),
    }),
  ),
  ev(
    'FactsUpdated',
    z.object({
      extractionId: z.string(),
      facts: GuestFactsSchema,
      changed: z.array(z.string()),
      title: z.string(),
      category: CategorySchema,
    }),
  ),
  ev(
    'PriorityChanged',
    z.object({
      from: PrioritySchema,
      to: PrioritySchema,
      dueAt: IsoSchema.nullable(),
      reason: z.string(),
      /** Human-readable reasons (e.g. from assessPriority). */
      reasons: z.array(z.string()),
    }),
  ),
  ev('SubticketOpened', z.object({ subticket: SubticketSchema })),
  ev('SubticketCompleted', z.object({ subticketId: z.string(), outcome: z.string().nullable() })),
  ev('SubticketCancelled', z.object({ subticketId: z.string(), reason: z.string() })),
  ev(
    'SubticketStatusChanged',
    z.object({
      subticketId: z.string(),
      from: SubticketStatusSchema,
      to: SubticketStatusSchema,
      reason: z.string(),
      /** Set when `to` is 'blocked'. */
      blockedBy: SubticketBlockerSchema.nullable().optional(),
    }),
  ),
  /** Ownership: ticketId is this stream's root ticket or one of its subtickets. */
  ev('TicketClaimed', z.object({ ticketId: z.string(), assignee: z.string(), team: TeamIdSchema })),
  ev(
    'TicketReleased',
    z.object({ ticketId: z.string(), previousAssignee: z.string(), reason: z.string() }),
  ),
  ev('HandoverRequested', z.object({ ticketId: z.string(), handover: PendingHandoverSchema })),
  ev(
    'HandoverAccepted',
    z.object({
      ticketId: z.string(),
      handoverId: z.string(),
      owningTeam: TeamIdSchema,
      assignee: z.string().nullable(),
    }),
  ),
  ev(
    'HandoverDeclined',
    z.object({ ticketId: z.string(), handoverId: z.string(), reason: z.string() }),
  ),
  ev(
    'HandoverEscalated',
    z.object({
      ticketId: z.string(),
      handoverId: z.string(),
      waitedMinutes: z.number().int().nonnegative(),
      escalatedTo: NextActorSchema,
    }),
  ),
  ev(
    'ShiftEndPrompted',
    z.object({ ticketId: z.string(), assignee: z.string(), offDutyAt: IsoSchema }),
  ),
  /** Tree across streams: a case became the child of an incident (it stays live). */
  ev('AttachedToIncident', z.object({ incidentId: z.string() })),
  ev('ChildTicketUpdated', z.object({ child: ChildRefSchema })),
  ev('ParentTicketUpdated', z.object({ parent: ParentSummarySchema })),
  /** Agent loop: what the agent proposed and what a human decided. */
  ev('ProposalRecorded', z.object({ proposal: ProposalSchema })),
  ev('DecisionRecorded', z.object({ decision: DecisionSchema })),
  /** A backup access code was shown to the verified guest. Resource ids only, NEVER the code. */
  ev(
    'AccessCodeReleased',
    z.object({
      reservationId: z.string(),
      actionId: z.string(),
      /** smart lock id (sml-…) or key box reference (unit id + source). */
      resourceRef: z.string(),
      kind: z.enum(['smart_lock_code', 'key_box']),
      channel: z.enum(['guest_app', 'voice', 'chat']),
    }),
  ),
  ev(
    'StatusChanged',
    z.object({ from: CaseStatusSchema, to: CaseStatusSchema, reason: z.string() }),
  ),
  ev('InternalNoteAdded', z.object({ noteId: z.string(), text: z.string() })),
  ev(
    'PolicyEvaluated',
    z.object({
      subject: PolicySubjectSchema,
      actionType: ActionTypeSchema.nullable(),
      actionId: z.string().nullable(),
      allowed: z.boolean(),
      rule: z.string(),
      reason: z.string(),
    }),
  ),
  ev('ActionProposed', z.object({ action: ActionSchema })),
  ev('ActionApprovalAdded', z.object({ actionId: z.string(), approval: ApprovalSchema })),
  ev('ActionApproved', z.object({ actionId: z.string(), amount: MoneySchema.nullable() })),
  ev('ActionRejected', z.object({ actionId: z.string(), reason: z.string() })),
  ev('ActionExecuted', z.object({ actionId: z.string(), result: z.string().nullable() })),
  ev(
    'ApprovalRerouted',
    z.object({
      actionId: z.string(),
      from: ApproverSchema,
      to: ApproverSchema,
      amount: MoneySchema.nullable(),
      reason: z.string(),
    }),
  ),
  ev(
    'ApproverUnavailable',
    z.object({
      actionId: z.string(),
      approver: ApproverSchema,
      availableFrom: IsoSchema,
      fallbackTeam: TeamIdSchema.nullable(),
      fallbackLimitEur: z.number().nullable(),
    }),
  ),
  ev('OwnerConsentRequested', z.object({ consent: OwnerConsentSchema })),
  ev(
    'OwnerReplyRecorded',
    z.object({
      consentId: z.string(),
      reply: OwnerReplySchema,
      channel: ConsentChannelSchema,
      written: z.boolean(),
      text: z.string().nullable(),
      unavailableUntil: IsoSchema.nullable(),
    }),
  ),
  ev('OwnerConsentOverridden', z.object({ consentId: z.string(), reason: z.string() })),
  ev('ConversationLinked', z.object({ conversationId: z.string() })),
  ev('ReservationLinked', z.object({ reservation: AffectedReservationSchema, reason: z.string() })),
  ev('MergedIntoIncident', z.object({ incidentId: z.string() })),
  ev(
    'ChildCaseAttached',
    z.object({
      childCaseId: z.string(),
      reservations: z.array(AffectedReservationSchema),
      unitIds: z.array(z.string()),
      conversationIds: z.array(z.string()),
    }),
  ),
  ev('GuestNotified', z.object({ notice: GuestNoticeSchema })),
  ev('FixReported', z.object({ by: ActorRefSchema, text: z.string() })),
  ev(
    'FixConfirmed',
    z.object({
      by: z.enum(['guest', 'staff', 'parent_incident']),
      reservationId: z.string().nullable(),
    }),
  ),
  ev('FixDisputed', z.object({ reservationId: z.string().nullable(), text: z.string() })),
  ev(
    'GuestAnswered',
    z.object({
      reservationId: z.string(),
      actionId: z.string().nullable(),
      answer: z.enum(['accepts', 'declines']),
      text: z.string().nullable(),
    }),
  ),
  ev('ExternalPartyReported', z.object({ report: ExternalReportSchema })),
  ev(
    'ExpectedResolutionChanged',
    z.object({
      at: IsoSchema.nullable(),
      precision: z.enum(['time', 'day']),
      waitingReason: WaitingReasonSchema.nullable(),
      reason: z.string(),
    }),
  ),
  ev('ReservationChangeRecorded', z.object({ change: ReservationChangeSchema })),
  ev('JobLinked', z.object({ jobId: z.number().int(), subticketId: z.string().nullable() })),
  ev(
    'JobChangeRecorded',
    z.object({
      jobId: z.number().int(),
      change: z.enum(['created', 'rescheduled', 'cancelled', 'finished', 'delayed', 'reassigned']),
      scheduledDate: z.string().nullable(),
      scheduledTime: z.string().nullable(),
      note: z.string().nullable(),
    }),
  ),
  ev('WarningRaised', z.object({ warning: WarningSchema })),
  /** A photo or file was stored for this ticket (metadata only; the bytes live in the BlobStore). */
  ev(
    'AttachmentAdded',
    z.object({
      attachmentId: z.string(),
      kind: z.enum(['photo', 'file']),
      contentType: z.string(),
      sizeBytes: z.number().int().nonnegative(),
    }),
  ),
  /** An outbound notification was attempted (delivered or not). Recipient hashed. */
  ev('NotificationAttempted', z.object({ attempt: NotificationAttemptSchema })),
  ev('CaseReopened', z.object({ reason: z.string() })),
  ev('CaseCancelled', z.object({ reason: z.string() })),
  ev(
    'SlaDueSoon',
    z.object({
      target: z.enum(['ticket', 'subticket']),
      subticketId: z.string().nullable(),
      dueAt: IsoSchema,
    }),
  ),
  ev(
    'SlaBreached',
    z.object({
      target: z.enum(['ticket', 'subticket']),
      subticketId: z.string().nullable(),
      dueAt: IsoSchema,
    }),
  ),
  ev(
    'GuestUpdateDue',
    z.object({
      reservationId: z.string(),
      dueAt: IsoSchema,
      lastNoticeAt: IsoSchema.nullable(),
    }),
  ),
  ev(
    'EscalationStepReached',
    z.object({
      step: z.enum(['call_again', 'pm_lead_decides']),
      ref: z.string().nullable(),
      reason: z.string(),
    }),
  ),
]);

export type CaseEvent = z.infer<typeof CaseEventSchema>;
export type CaseEventType = CaseEvent['type'];
export type EventOf<T extends CaseEventType> = Extract<CaseEvent, { type: T }>;
export type PayloadOf<T extends CaseEventType> = EventOf<T>['payload'];
