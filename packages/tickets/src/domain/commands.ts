import { z } from 'zod';
import {
  AffectedReservationSchema,
  ConsentChannelSchema,
  ExternalOutcomeSchema,
  GuestNoticeKindSchema,
  OwnerReplySchema,
  ReservationChangeSchema,
} from './case.js';
import {
  ActionParamsSchema,
  ActorSchema,
  ExternalPartySchema,
  IsoSchema,
  ReservationIdSchema,
} from './common.js';
import {
  ActionTypeSchema,
  CaseStatusSchema,
  CategorySchema,
  GuestRelationSchema,
  PrioritySchema,
  ScopeSchema,
  TaskKindSchema,
  TeamIdSchema,
  WaitingReasonSchema,
} from './enums.js';
import { GuestCaseInputSchema } from './guest-case.js';

/** A task as requested; the core fills in id, status, timestamps and a default due time. */
export const TaskDraftSchema = z.object({
  kind: TaskKindSchema,
  team: TeamIdSchema,
  description: z.string().min(1).max(1000),
  priority: PrioritySchema.optional(),
  dueAt: IsoSchema.optional(),
  jobId: z.number().int().optional(),
  externalParty: ExternalPartySchema.optional(),
  blockedBy: z
    .object({
      kind: z.enum(['task', 'action', 'owner_consent', 'external_party']),
      ref: z.string(),
    })
    .optional(),
  needsLead: z.boolean().optional(),
});
export type TaskDraft = z.infer<typeof TaskDraftSchema>;

export const WarningDraftSchema = z.object({
  code: z.string(),
  message: z.string(),
  dueAt: IsoSchema.nullable(),
  ref: z.string().nullable(),
});
export type WarningDraft = z.infer<typeof WarningDraftSchema>;

/** What a detector or the incident logic proposes. Pure data, no side effects. */
export const ProposedCaseSchema = z.object({
  detector: z.string(),
  /** Running a detector twice must not open the same case twice. */
  dedupeKey: z.string(),
  title: z.string(),
  category: CategorySchema,
  priority: PrioritySchema,
  scope: ScopeSchema,
  unitIds: z.array(z.string()),
  buildingId: z.string().nullable(),
  propertyId: z.string().nullable(),
  affectedReservations: z.array(AffectedReservationSchema),
  responsibleTeam: TeamIdSchema,
  guestVisibility: z.enum(['always', 'after_notice']),
  isBuildingEmergency: z.boolean(),
  tasks: z.array(TaskDraftSchema),
  warnings: z.array(WarningDraftSchema),
  notes: z.array(z.string()),
  waitingReason: WaitingReasonSchema.nullable(),
  expectedResolutionAt: IsoSchema.nullable(),
});
export type ProposedCase = z.infer<typeof ProposedCaseSchema>;

const base = { caseId: z.string(), actor: ActorSchema };

const cmd = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ ...base, type: z.literal(type), ...shape });

export const CommandSchema = z.discriminatedUnion('type', [
  cmd('OpenCaseFromGuestCase', { guestCase: GuestCaseInputSchema }),
  cmd('OpenProactiveCase', { proposal: ProposedCaseSchema }),
  cmd('UpdateFacts', { guestCase: GuestCaseInputSchema }),
  cmd('ChangePriority', { priority: PrioritySchema, reason: z.string().min(1) }),
  cmd('AssignResponsibleTeam', { team: TeamIdSchema, reason: z.string().min(1) }),
  cmd('AddTask', { task: TaskDraftSchema }),
  cmd('HandOverTask', { taskId: z.string(), toTeam: TeamIdSchema, reason: z.string().min(1) }),
  cmd('CompleteTask', { taskId: z.string(), outcome: z.string().optional() }),
  cmd('CancelTask', { taskId: z.string(), reason: z.string().min(1) }),
  cmd('ChangeStatus', { to: CaseStatusSchema, reason: z.string().min(1) }),
  cmd('AddInternalNote', { text: z.string().min(1).max(4000) }),
  cmd('ProposeAction', {
    actionType: ActionTypeSchema,
    amountEur: z.number().nonnegative().optional(),
    params: ActionParamsSchema.default({}),
    reason: z.string().min(1).max(1000),
  }),
  cmd('ApproveAction', {
    actionId: z.string(),
    /** Approving with a different amount re-checks the approver's limit. */
    amountEur: z.number().nonnegative().optional(),
  }),
  cmd('RejectAction', { actionId: z.string(), reason: z.string().min(1) }),
  cmd('ExecuteAction', { actionId: z.string(), result: z.string().optional() }),
  cmd('RequestOwnerConsent', {
    actionId: z.string(),
    purpose: z.string().min(1),
    channel: ConsentChannelSchema,
  }),
  cmd('RecordOwnerReply', {
    consentId: z.string(),
    reply: OwnerReplySchema,
    channel: ConsentChannelSchema,
    text: z.string().optional(),
    unavailableUntil: IsoSchema.optional(),
  }),
  cmd('OverrideOwnerConsent', { consentId: z.string(), reason: z.string().min(1) }),
  cmd('LinkConversation', { conversationId: z.string().min(1) }),
  cmd('LinkReservation', {
    reservationId: ReservationIdSchema,
    relation: GuestRelationSchema,
    reason: z.string().min(1),
  }),
  cmd('MergeIntoIncident', { incidentId: z.string() }),
  cmd('AttachChildCase', {
    childCaseId: z.string(),
    childCategory: CategorySchema,
    reservations: z.array(AffectedReservationSchema),
    unitIds: z.array(z.string()),
    conversationIds: z.array(z.string()),
  }),
  cmd('RecordGuestNotified', {
    reservationId: ReservationIdSchema,
    kind: GuestNoticeKindSchema,
    channel: z.enum(['chat', 'voice', 'email', 'sms', 'app']),
    templateKey: z.string().optional(),
  }),
  cmd('GuestReportsFixed', { reservationId: ReservationIdSchema, text: z.string().optional() }),
  cmd('GuestReportsStillBroken', { reservationId: ReservationIdSchema, text: z.string().min(1) }),
  cmd('GuestAnswers', {
    reservationId: ReservationIdSchema,
    answer: z.enum(['accepts', 'declines']),
    actionId: z.string().optional(),
    text: z.string().optional(),
  }),
  cmd('ConfirmFix', { note: z.string().optional() }),
  cmd('RecordExternalReport', {
    party: ExternalPartySchema,
    outcome: ExternalOutcomeSchema,
    text: z.string().max(4000),
  }),
  cmd('SetExpectedResolution', {
    at: IsoSchema.nullable(),
    precision: z.enum(['time', 'day']),
    waitingReason: WaitingReasonSchema.nullable(),
    reason: z.string().min(1),
  }),
  cmd('RecordReservationChange', { change: ReservationChangeSchema }),
  cmd('LinkJob', { jobId: z.number().int(), taskId: z.string().optional() }),
  cmd('RecordJobChange', {
    jobId: z.number().int(),
    change: z.enum(['created', 'rescheduled', 'cancelled', 'finished', 'delayed', 'reassigned']),
    scheduledDate: z.string().nullable().optional(),
    scheduledTime: z.string().nullable().optional(),
    note: z.string().optional(),
  }),
  cmd('RaiseWarning', {
    code: z.string(),
    message: z.string(),
    dueAt: IsoSchema.nullable(),
    ref: z.string().nullable(),
  }),
  cmd('Reopen', { reason: z.string().min(1) }),
  cmd('Cancel', { reason: z.string().min(1) }),
]);

export type Command = z.infer<typeof CommandSchema>;
export type CommandType = Command['type'];
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;
/** Command as callers may write it (defaults not applied yet). */
export type CommandInput = z.input<typeof CommandSchema>;
