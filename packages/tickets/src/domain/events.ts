import { z } from 'zod';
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
  TaskSchema,
  WarningSchema,
} from './case.js';
import { ApproverSchema, IsoSchema } from './common.js';
import {
  ActionTypeSchema,
  CaseStatusSchema,
  CategorySchema,
  EventSourceSchema,
  PrioritySchema,
  ScopeSchema,
  TeamIdSchema,
  WaitingReasonSchema,
} from './enums.js';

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
  source: EventSourceSchema,
  actorId: z.string().nullable(),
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
  'complete_task',
  'change_priority',
  'command',
]);

export const CaseEventSchema = z.discriminatedUnion('type', [
  ev(
    'CaseOpened',
    z.object({
      title: z.string(),
      category: CategorySchema,
      priority: PrioritySchema,
      scope: ScopeSchema,
      refs: CaseRefsSchema,
      affectedReservations: z.array(AffectedReservationSchema),
      responsibleTeam: TeamIdSchema,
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
    }),
  ),
  ev(
    'ResponsibleTeamChanged',
    z.object({ from: TeamIdSchema, to: TeamIdSchema, reason: z.string() }),
  ),
  ev('TaskAdded', z.object({ task: TaskSchema })),
  ev(
    'TaskHandedOver',
    z.object({
      taskId: z.string(),
      fromTeam: TeamIdSchema,
      toTeam: TeamIdSchema,
      reason: z.string(),
      dueAt: IsoSchema.nullable(),
    }),
  ),
  ev('TaskCompleted', z.object({ taskId: z.string(), outcome: z.string().nullable() })),
  ev('TaskCancelled', z.object({ taskId: z.string(), reason: z.string() })),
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
    z.object({ by: z.enum(['guest', 'staff']), reservationId: z.string().nullable() }),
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
  ev('JobLinked', z.object({ jobId: z.number().int(), taskId: z.string().nullable() })),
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
  ev('CaseReopened', z.object({ reason: z.string() })),
  ev('CaseCancelled', z.object({ reason: z.string() })),
  ev(
    'SlaDueSoon',
    z.object({
      target: z.enum(['case', 'task']),
      taskId: z.string().nullable(),
      dueAt: IsoSchema,
    }),
  ),
  ev(
    'SlaBreached',
    z.object({
      target: z.enum(['case', 'task']),
      taskId: z.string().nullable(),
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
