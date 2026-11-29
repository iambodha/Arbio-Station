import { ExecutionProofSchema } from '@arbio-station/contracts-core';
import { z } from 'zod';
import { DecisionSchema, ProposalSchema } from './agent.js';
import {
  ActionParamsSchema,
  ActorRefSchema,
  AffectedReservationSchema,
  ApproverSchema,
  ExternalPartySchema,
  HourMinuteSchema,
  IsoSchema,
  LocalDateSchema,
  ReservationIdSchema,
  UnitIdSchema,
} from './common.js';
import {
  ActionStateSchema,
  ActionTypeSchema,
  CaseStatusSchema,
  CategorySchema,
  GuestFacingStatusSchema,
  PrioritySchema,
  RootTicketKindSchema,
  ScopeSchema,
  SubticketStatusSchema,
  TeamIdSchema,
  TierSchema,
  WaitingOnSchema,
  WaitingReasonSchema,
  WorkKindSchema,
} from './enums.js';
import { DemandedCompensationSchema, GuestRequestSchema, ImpactSchema } from './guest-case.js';
import {
  ChildRefSchema,
  NextActorSchema,
  ParentSummarySchema,
  PendingHandoverSchema,
} from './tree.js';

export { type ActorRef, ActorRefSchema } from './common.js';

/** Facts about the guest's problem. Latest fact wins; every revision is kept. */
export const GuestFactsSchema = z.object({
  summary: z.string(),
  symptoms: z.array(z.string()),
  selfHelpTried: z.array(z.string()),
  guestRequests: z.array(GuestRequestSchema),
  vulnerableGuests: z.boolean(),
  reviewThreat: z.boolean(),
  demandedCompensation: DemandedCompensationSchema.nullable(),
  impact: ImpactSchema.nullable(),
  language: z.string(),
});
export type GuestFacts = z.infer<typeof GuestFactsSchema>;

export const FactsRevisionSchema = z.object({
  extractionId: z.string(),
  at: IsoSchema,
  facts: GuestFactsSchema,
  changed: z.array(z.string()),
});

/** tick prompted the assignee to hand over before going off duty; cleared when it changes hands. */
export const ShiftEndPromptSchema = z.object({ assignee: z.string(), offDutyAt: IsoSchema });
export type ShiftEndPrompt = z.infer<typeof ShiftEndPromptSchema>;

export const SubticketBlockerSchema = z.object({
  kind: z.enum(['subticket', 'action', 'owner_consent', 'external_party']),
  ref: z.string(),
});

/**
 * Subticket: work for exactly one team, with its own lifecycle, events, SLA and owner.
 * Lives inside its parent's event stream (incident or case).
 */
export const SubticketSchema = z.object({
  id: z.string(),
  ticketKind: z.literal('subticket'),
  parentId: z.string(),
  /** What kind of work (repair, contact_guest, …). */
  kind: WorkKindSchema,
  owningTeam: TeamIdSchema,
  /** Optional person in owningTeam who claimed it. */
  assignee: z.string().nullable(),
  pendingHandover: PendingHandoverSchema.nullable(),
  /** Open shift-end prompt: the assignee goes off duty and should hand over. */
  shiftEndPrompt: ShiftEndPromptSchema.nullable(),
  description: z.string(),
  status: SubticketStatusSchema,
  priority: PrioritySchema,
  dueAt: IsoSchema.nullable(),
  jobId: z.number().int().nullable(),
  externalParty: ExternalPartySchema.nullable(),
  blockedBy: SubticketBlockerSchema.nullable(),
  /** Only a team lead may complete it (e.g. the 60-minute decision in HOW_WE_WORK §11.5). */
  needsLead: z.boolean(),
  createdAt: IsoSchema,
  completedAt: IsoSchema.nullable(),
  outcome: z.string().nullable(),
  handovers: z.array(
    z.object({ from: TeamIdSchema, to: TeamIdSchema, at: IsoSchema, reason: z.string() }),
  ),
  /** Derived after every event: who must act next on this subticket. */
  nextActor: NextActorSchema,
});
export type Subticket = z.infer<typeof SubticketSchema>;

export const MoneySchema = z.object({
  amount: z.number().nonnegative(),
  currency: z.literal('EUR'),
});

export const ApprovalSchema = z.object({
  actorId: z.string(),
  team: TeamIdSchema,
  roles: z.array(z.string()),
  at: IsoSchema,
  /** Which part of a two-person approval this covers. */
  covers: z.enum(['full', 'finops', 'senior']),
});

/** Something the system or a person wants to do, gated by tier and approver. */
export const ActionSchema = z.object({
  id: z.string(),
  type: ActionTypeSchema,
  tier: TierSchema,
  requiredApprover: ApproverSchema,
  needsOwnerConsent: z.boolean(),
  consentId: z.string().nullable(),
  state: ActionStateSchema,
  amount: MoneySchema.nullable(),
  params: ActionParamsSchema,
  reason: z.string(),
  policyNotes: z.array(z.string()),
  proposedBy: ActorRefSchema,
  proposedAt: IsoSchema,
  approvals: z.array(ApprovalSchema),
  decidedAt: IsoSchema.nullable(),
  rejectedReason: z.string().nullable(),
  executedAt: IsoSchema.nullable(),
  executedBy: ActorRefSchema.nullable(),
  executionProof: ExecutionProofSchema.optional(),
});
export type Action = z.infer<typeof ActionSchema>;

export const ConsentChannelSchema = z.enum(['email', 'letter', 'phone', 'in_person']);
export type ConsentChannel = z.infer<typeof ConsentChannelSchema>;

export const OwnerReplySchema = z.enum([
  'granted',
  'declined',
  'out_of_office',
  'wants_call',
  'question',
]);
export type OwnerReply = z.infer<typeof OwnerReplySchema>;

export const OwnerConsentSchema = z.object({
  id: z.string(),
  actionId: z.string().nullable(),
  purpose: z.string(),
  amountEur: z.number().nullable(),
  requestedAt: IsoSchema,
  requestedBy: z.string().nullable(),
  status: z.enum(['pending', 'granted', 'declined', 'overridden']),
  replies: z.array(
    z.object({
      at: IsoSchema,
      reply: OwnerReplySchema,
      channel: ConsentChannelSchema,
      written: z.boolean(),
    }),
  ),
  ownerUnavailableUntil: IsoSchema.nullable(),
  decidedAt: IsoSchema.nullable(),
});
export type OwnerConsent = z.infer<typeof OwnerConsentSchema>;

export const NoteSchema = z.object({
  id: z.string(),
  at: IsoSchema,
  text: z.string(),
  author: ActorRefSchema,
});

export const GuestNoticeKindSchema = z.enum([
  'first_response',
  'update',
  'warning',
  'offer',
  'question',
  'resolution',
]);
export type GuestNoticeKind = z.infer<typeof GuestNoticeKindSchema>;

export const GuestNoticeSchema = z.object({
  reservationId: ReservationIdSchema,
  at: IsoSchema,
  kind: GuestNoticeKindSchema,
  channel: z.enum(['chat', 'voice', 'email', 'sms', 'app']),
  templateKey: z.string().nullable(),
});

export const WarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  at: IsoSchema,
  dueAt: IsoSchema.nullable(),
  ref: z.string().nullable(),
});
export type CaseWarning = z.infer<typeof WarningSchema>;

export const ExternalOutcomeSchema = z.discriminatedUnion('kind', [
  /** A plan with an expected fix time (e.g. "heating works again at 16:00"). */
  z.object({
    kind: z.literal('plan'),
    eta: IsoSchema.nullable(),
    etaPrecision: z.enum(['time', 'day']),
  }),
  z.object({
    kind: z.literal('visit_options'),
    options: z.array(
      z.object({ at: IsoSchema, label: z.string(), estimatedCostEur: z.number().nullable() }),
    ),
  }),
  z.object({
    kind: z.literal('needs_part'),
    eta: IsoSchema.nullable(),
    etaPrecision: z.enum(['time', 'day']),
    safeTemporaryFix: z.boolean(),
  }),
  z.object({ kind: z.literal('fixed') }),
  z.object({ kind: z.literal('no_fix_possible') }),
  z.object({ kind: z.literal('no_answer') }),
  z.object({ kind: z.literal('quote'), amountEur: z.number().nonnegative() }),
  z.object({ kind: z.literal('info') }),
]);
export type ExternalOutcome = z.infer<typeof ExternalOutcomeSchema>;

export const ExternalReportSchema = z.object({
  at: IsoSchema,
  party: ExternalPartySchema,
  outcome: ExternalOutcomeSchema,
  text: z.string(),
});
export type ExternalReport = z.infer<typeof ExternalReportSchema>;

export const ReservationChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('late_checkout'),
    reservationId: ReservationIdSchema,
    newCheckOutTime: HourMinuteSchema,
  }),
  z.object({
    kind: z.literal('extension'),
    reservationId: ReservationIdSchema,
    newDepartureDate: LocalDateSchema,
    /** Set when the extension was booked by hand as a new reservation (HOW_WE_WORK §3.3). */
    newReservationId: ReservationIdSchema.nullable(),
  }),
  z.object({
    kind: z.literal('early_checkin'),
    reservationId: ReservationIdSchema,
    newCheckInTime: HourMinuteSchema,
  }),
]);
export type ReservationChange = z.infer<typeof ReservationChangeSchema>;

export { type AffectedReservation, AffectedReservationSchema } from './common.js';

export const CaseRefsSchema = z.object({
  reservationIds: z.array(ReservationIdSchema),
  unitIds: z.array(UnitIdSchema),
  buildingId: z.string().nullable(),
  propertyId: z.string().nullable(),
});
export type CaseRefs = z.infer<typeof CaseRefsSchema>;

export const CaseOriginSchema = z.object({
  kind: z.enum(['guest_case', 'detector', 'staff']),
  detector: z.string().nullable(),
  dedupeKey: z.string().nullable(),
});

/** Root ticket (incident or case). One event stream per root ticket. */
export const CaseSchema = z.object({
  id: z.string(),
  problemId: z.string(),
  /** incident = building/property scope; case = one guest problem (or one internal problem). */
  ticketKind: RootTicketKindSchema,
  title: z.string(),
  category: CategorySchema,
  priority: PrioritySchema,
  /** Human-readable reasons of the latest priority change (PriorityChanged.reasons); [] before. */
  priorityReasons: z.array(z.string()).default([]),
  scope: ScopeSchema,
  refs: CaseRefsSchema,
  affectedReservations: z.array(AffectedReservationSchema),
  /** The team that owns the ticket. Guest Communication stays guestOwnerTeam. */
  owningTeam: TeamIdSchema,
  /** Optional person in owningTeam who claimed it. */
  assignee: z.string().nullable(),
  pendingHandover: PendingHandoverSchema.nullable(),
  /** Open shift-end prompt: the assignee goes off duty and should hand over. */
  shiftEndPrompt: ShiftEndPromptSchema.nullable(),
  /** Always Guest Communication for guest-facing cases; null for internal-only cases. */
  guestOwnerTeam: TeamIdSchema.nullable(),
  /** 'after_notice': guests see nothing until Guest Communication has told them (HOW_WE_WORK §10.4). */
  guestVisibility: z.enum(['always', 'after_notice']),
  linkedConversationIds: z.array(z.string()),
  /** Parent incident for a child case; null for incidents and stand-alone cases. */
  parentId: z.string().nullable(),
  /** Latest summary of the parent incident (synced by the service). */
  parent: ParentSummarySchema.nullable(),
  childCaseIds: z.array(z.string()),
  /** Latest summaries of child cases (separate streams, synced by the service). */
  childCases: z.array(ChildRefSchema),
  /** Derived: subtickets + child cases. */
  children: z.array(ChildRefSchema),
  /** Derived: the open child with the earliest due time (null due times last). */
  blockingChild: ChildRefSchema.nullable(),
  /** Derived: who must act next on this ticket or its tree. */
  nextActor: NextActorSchema,
  status: CaseStatusSchema,
  waitingOn: WaitingOnSchema,
  waitingReason: WaitingReasonSchema.nullable(),
  /** First-response SLA: picked up and the guest has had an answer by then. */
  dueAt: IsoSchema.nullable(),
  /** When we honestly expect the problem to be fixed (or the flat to be ready). */
  expectedResolutionAt: IsoSchema.nullable(),
  expectedResolutionPrecision: z.enum(['time', 'day']),
  isBuildingEmergency: z.boolean(),
  origin: CaseOriginSchema,
  facts: GuestFactsSchema.nullable(),
  factsHistory: z.array(FactsRevisionSchema),
  subtickets: z.array(SubticketSchema),
  actions: z.array(ActionSchema),
  ownerConsents: z.array(OwnerConsentSchema),
  internalNotes: z.array(NoteSchema),
  /** Agent proposals recorded on this ticket (pending ones become decision cards). */
  proposals: z.array(ProposalSchema),
  /** Human decisions on cards. */
  decisions: z.array(DecisionSchema),
  guestNotices: z.array(GuestNoticeSchema),
  externalReports: z.array(ExternalReportSchema),
  reservationChanges: z.array(ReservationChangeSchema),
  linkedJobIds: z.array(z.number().int()),
  warnings: z.array(WarningSchema),
  escalations: z.array(
    z.object({ step: z.string(), at: IsoSchema, ref: z.string().nullable(), reason: z.string() }),
  ),
  fix: z.object({
    reportedAt: IsoSchema.nullable(),
    reportedBy: ActorRefSchema.nullable(),
    confirmedAt: IsoSchema.nullable(),
    confirmedBy: z.enum(['guest', 'staff', 'parent_incident']).nullable(),
  }),
  /** Timer keys already fired by tick(), so each timer fires once. */
  firedTimers: z.array(z.string()),
  /** Derived from status and waitingOn; never set directly. */
  guestFacingStatus: GuestFacingStatusSchema,
  createdAt: IsoSchema,
  updatedAt: IsoSchema,
  /** Number of events applied. Used for optimistic concurrency. */
  version: z.number().int().nonnegative(),
});
export type Case = z.infer<typeof CaseSchema>;
