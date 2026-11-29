import { z } from 'zod';
import { DecisionSchema, ProposalSchema } from './agent.js';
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
import { ProposedCaseSchema, SubticketDraftSchema } from './drafts.js';
import {
  ActionTypeSchema,
  CaseStatusSchema,
  CategorySchema,
  GuestRelationSchema,
  PrioritySchema,
  TeamIdSchema,
  WaitingReasonSchema,
} from './enums.js';
import { GuestCaseInputSchema } from './guest-case.js';
import { PriorityAssessmentSchema } from './priority.js';
import { NotificationAttemptSchema, StaffCaseInputSchema } from './staff-case.js';
import { ChildRefSchema, ParentSummarySchema } from './tree.js';

export {
  type ProposedCase,
  ProposedCaseSchema,
  type SubticketDraft,
  SubticketDraftSchema,
  type WarningDraft,
  WarningDraftSchema,
} from './drafts.js';
export {
  type NotificationAttempt,
  NotificationAttemptSchema,
  type StaffCaseInput,
  StaffCaseInputSchema,
} from './staff-case.js';

/** caseId = the event stream (root ticket: incident or case). */
const base = { caseId: z.string(), actor: ActorSchema };

const cmd = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ ...base, type: z.literal(type), ...shape });

export const CommandSchema = z.discriminatedUnion('type', [
  cmd('OpenCaseFromGuestCase', { guestCase: GuestCaseInputSchema }),
  cmd('OpenProactiveCase', { proposal: ProposedCaseSchema }),
  /** A staff member opens a ticket by hand (POST /tickets). Idempotent per requestId. */
  cmd('OpenStaffCase', { ticket: StaffCaseInputSchema }),
  cmd('UpdateFacts', { guestCase: GuestCaseInputSchema }),
  cmd('ChangePriority', {
    priority: PrioritySchema,
    reason: z.string().min(1),
    reasons: z.array(z.string()).default([]),
  }),
  /** Building-aware priority from assessPriority. The system may lower priority this way. */
  cmd('ApplyPriorityAssessment', { assessment: PriorityAssessmentSchema }),
  cmd('OpenSubticket', { subticket: SubticketDraftSchema }),
  cmd('StartSubticket', { subticketId: z.string() }),
  cmd('BlockSubticket', {
    subticketId: z.string(),
    blockedBy: z.object({
      kind: z.enum(['subticket', 'action', 'owner_consent', 'external_party']),
      ref: z.string(),
    }),
    reason: z.string().min(1),
  }),
  cmd('CompleteSubticket', { subticketId: z.string(), outcome: z.string().optional() }),
  cmd('CancelSubticket', { subticketId: z.string(), reason: z.string().min(1) }),
  /** Ownership. ticketId = this stream's root ticket or one of its subtickets. */
  cmd('ClaimTicket', { ticketId: z.string() }),
  cmd('ReleaseTicket', { ticketId: z.string(), reason: z.string().min(1) }),
  cmd('HandOverTicket', {
    ticketId: z.string(),
    toTeam: TeamIdSchema,
    toAssignee: z.string().min(1).optional(),
    reason: z.string().min(1),
  }),
  cmd('AcceptHandover', { ticketId: z.string() }),
  cmd('DeclineHandover', { ticketId: z.string(), reason: z.string().min(1) }),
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
  /** Phase 4: the verified guest receives an approved backup code (see core/decide-access.ts). */
  cmd('ReleaseBackupCode', {
    actionId: z.string(),
    channel: z.enum(['guest_app', 'voice', 'chat']),
  }),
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
  /** Duplicate of another ticket: becomes terminal 'merged'. */
  cmd('MergeIntoIncident', { incidentId: z.string() }),
  /** Child side of the tree: this case becomes a live child of an incident. */
  cmd('AttachToIncident', { incidentId: z.string() }),
  /** Service-only: keep the parent's copy of a child case current. */
  cmd('SyncChildTicket', { child: ChildRefSchema }),
  /** Service-only: keep a child case's copy of its parent incident current. */
  cmd('SyncParentTicket', { parent: ParentSummarySchema }),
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
  cmd('LinkJob', { jobId: z.number().int(), subticketId: z.string().optional() }),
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
  /** Agent loop. */
  cmd('RecordProposal', { proposal: ProposalSchema }),
  /** A photo or file was stored for this ticket (the bytes live outside the event store). */
  cmd('RecordAttachment', {
    attachmentId: z.string().regex(/^att-[A-Za-z0-9_-]{6,64}$/),
    kind: z.enum(['photo', 'file']),
    contentType: z.string().min(3).max(100),
    sizeBytes: z.number().int().nonnegative(),
  }),
  /** The API tried to notify someone about this ticket (delivered or not, with the reason). */
  cmd('RecordNotificationAttempt', { attempt: NotificationAttemptSchema }),
  cmd('RecordDecision', { decision: DecisionSchema }),
  cmd('Reopen', { reason: z.string().min(1) }),
  cmd('Cancel', { reason: z.string().min(1) }),
]);

export type Command = z.infer<typeof CommandSchema>;
export type CommandType = Command['type'];
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;
/** Command as callers may write it (defaults not applied yet). */
export type CommandInput = z.input<typeof CommandSchema>;
