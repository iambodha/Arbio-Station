import { z } from 'zod';
import { ActorRefSchema } from '../actor.js';
import {
  AgentModeSchema,
  CancellationReasonSchema,
  CaseStateSchema,
  WaitingOnSchema,
} from '../case-state.js';
import { EscalationSchema } from '../escalation.js';
import {
  BuildingIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  DeviceIdSchema,
  EvidenceIdSchema,
  FollowupIdSchema,
  IncidentIdSchema,
  JobIdSchema,
  NoteIdSchema,
  ProblemIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  ResolutionIdSchema,
  StaffIdSchema,
  SubticketIdSchema,
  TeamIdSchema,
  TenantIdSchema,
  UnitIdSchema,
} from '../ids.js';
import { UtcTimestampSchema } from '../primitives.js';
import { component } from '../registry.js';

export const PrioritySchema = component(
  'Priority',
  z.enum(['urgent', 'high', 'medium', 'low']),
  'Case priority.',
);
export type Priority = z.infer<typeof PrioritySchema>;

/** Coarse classification (same values as packages/tickets Category). NOT an identity key. */
export const ProblemCategorySchema = component(
  'ProblemCategory',
  z.enum([
    'heating_hot_water',
    'water',
    'power',
    'access',
    'cleaning',
    'equipment',
    'internet',
    'safety',
    'pests',
    'mould_damp',
    'noise',
    'double_booking',
    'stay_change',
    'compensation',
    'relocation',
    'parking',
    'item_request',
    'other',
  ]),
  'Coarse problem category. Two problems of the same category are NOT the same problem (A-014).',
);
export type ProblemCategory = z.infer<typeof ProblemCategorySchema>;

/** Problem-instance identity (A-014): object + location + symptom + time window. */
export const ProblemFingerprintSchema = component(
  'ProblemFingerprint',
  z.object({
    category: ProblemCategorySchema,
    object: z.object({
      kind: z.enum([
        'equipment',
        'device',
        'unit',
        'building_system',
        'reservation',
        'service',
        'none',
      ]),
      ref: z.string().max(100).nullable().describe('Equipment/device/system id when known.'),
      label: z.string().max(200).nullable().describe('e.g. "dishwasher", "front door lock".'),
    }),
    location: z.object({
      unitId: UnitIdSchema.nullable(),
      buildingId: BuildingIdSchema.nullable(),
      room: z.string().max(100).nullable(),
    }),
    symptom: z
      .string()
      .min(1)
      .max(200)
      .describe('Normalized symptom, e.g. "no heat", "lock battery low".'),
    observedFrom: UtcTimestampSchema,
    observedUntil: UtcTimestampSchema.nullable(),
    key: z.string().max(200).nullable().describe('Deterministic key computed by correlation.'),
  }),
  'What makes a problem instance distinct (A-014).',
);
export type ProblemFingerprint = z.infer<typeof ProblemFingerprintSchema>;

export const ProblemSchema = component(
  'Problem',
  z.object({
    id: ProblemIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema.describe('The case that currently owns this problem.'),
    status: z.enum(['active', 'resolved', 'dismissed', 'duplicate']),
    title: z.string().min(1).max(200),
    fingerprint: ProblemFingerprintSchema,
    facts: z.object({
      summary: z.string().max(2000),
      symptoms: z.array(z.string().max(200)),
      selfHelpTried: z.array(z.string().max(200)),
      guestImpact: z.enum(['none', 'minor', 'major', 'blocking']).nullable(),
      vulnerableGuests: z.boolean(),
      safetyRisk: z.boolean(),
    }),
    reservationId: ReservationIdSchema.nullable(),
    unitId: UnitIdSchema.nullable(),
    propertyId: PropertyIdSchema.nullable(),
    incidentId: IncidentIdSchema.nullable(),
    duplicateOfProblemId: ProblemIdSchema.nullable(),
    verifierId: z
      .string()
      .min(1)
      .max(100)
      .describe('Problem-type resolution verifier (A-021), e.g. "heating@1".'),
    resolutionId: ResolutionIdSchema.nullable(),
    reportCount: z.number().int().min(0),
    firstReportedAt: UtcTimestampSchema,
    lastReportedAt: UtcTimestampSchema,
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
  }),
  'One real-world problem instance (A-015). problem_id ≠ case_id ≠ incident_id.',
);
export type Problem = z.infer<typeof ProblemSchema>;

export const NextEventSchema = component(
  'NextEvent',
  z.object({
    kind: z.enum([
      'agent_step',
      'followup',
      'guest_reply',
      'provider_callback',
      'approval',
      'human_action',
      'verification',
      'timer',
    ]),
    description: z.string().min(1).max(500),
    dueAt: UtcTimestampSchema,
    followupId: FollowupIdSchema.nullable(),
  }),
  'The next expected event and its deadline. Every unresolved case has one (A-017).',
);
export type NextEvent = z.infer<typeof NextEventSchema>;

export const SlaRiskSchema = component(
  'SlaRisk',
  z.enum(['none', 'on_track', 'at_risk', 'breached']),
  'SLA status of a case.',
);

export const CaseOwnerSchema = component(
  'CaseOwner',
  z.object({
    team: TeamIdSchema,
    assigneeStaffId: StaffIdSchema.nullable(),
  }),
  'Accountable team and (optional) person. The agent is a contributor, never the owner (S-013).',
);

export const PendingHandoverSchema = component(
  'PendingHandover',
  z.object({
    toTeam: TeamIdSchema,
    toStaffId: StaffIdSchema.nullable(),
    requestedBy: ActorRefSchema,
    reason: z.string().min(1).max(1000),
    requestedAt: UtcTimestampSchema,
  }),
  'A handover waiting for the receiving team to accept or decline.',
);

export const CaseSchema = component(
  'Case',
  z.object({
    id: CaseIdSchema,
    tenantId: TenantIdSchema,
    title: z.string().min(1).max(200),
    state: CaseStateSchema,
    priority: PrioritySchema,
    category: ProblemCategorySchema.describe('Category of the primary problem.'),
    primaryProblemId: ProblemIdSchema,
    problemIds: z.array(ProblemIdSchema).min(1),
    incidentId: IncidentIdSchema.nullable(),
    scope: z.object({
      reservationIds: z.array(ReservationIdSchema),
      unitIds: z.array(UnitIdSchema),
      propertyId: PropertyIdSchema.nullable(),
      buildingId: BuildingIdSchema.nullable(),
    }),
    owner: CaseOwnerSchema,
    pendingHandover: PendingHandoverSchema.nullable(),
    agentMode: AgentModeSchema,
    waitingOn: WaitingOnSchema.nullable(),
    escalation: EscalationSchema.nullable(),
    nextEvent: NextEventSchema.nullable(),
    sla: z.object({ dueAt: UtcTimestampSchema.nullable(), risk: SlaRiskSchema }),
    conversationIds: z.array(ConversationIdSchema),
    cancellation: z
      .object({
        reason: CancellationReasonSchema,
        duplicateOfCaseId: CaseIdSchema.nullable(),
        note: z.string().max(1000).nullable(),
      })
      .nullable(),
    resolutionId: ResolutionIdSchema.nullable(),
    legacyTicketId: z
      .string()
      .max(64)
      .nullable()
      .describe('packages/tickets ticket id this case was migrated from.'),
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
    version: z.number().int().min(1).describe('Optimistic-concurrency version (ETag).'),
  }),
  'The unit of operational work and accountability around one primary problem.',
);
export type Case = z.infer<typeof CaseSchema>;

export const SubticketSchema = component(
  'Subticket',
  z.object({
    id: SubticketIdSchema,
    caseId: CaseIdSchema,
    kind: z.string().min(1).max(64).describe('Work kind, e.g. organise_technician, contact_guest.'),
    owningTeam: TeamIdSchema,
    assigneeStaffId: StaffIdSchema.nullable(),
    status: z.enum(['open', 'in_progress', 'blocked', 'done', 'cancelled']),
    description: z.string().max(2000),
    dueAt: UtcTimestampSchema.nullable(),
    outcome: z.string().max(2000).nullable(),
    createdAt: UtcTimestampSchema,
    completedAt: UtcTimestampSchema.nullable(),
  }),
  'Work for exactly one team inside a case.',
);
export type Subticket = z.infer<typeof SubticketSchema>;

export const CaseNoteSchema = component(
  'CaseNote',
  z.object({
    id: NoteIdSchema,
    caseId: CaseIdSchema,
    author: ActorRefSchema,
    text: z.string().min(1).max(4000),
    createdAt: UtcTimestampSchema,
  }),
  'Internal staff note. Never guest-visible.',
);
export type CaseNote = z.infer<typeof CaseNoteSchema>;

export const LinkReasonCodeSchema = component(
  'LinkReasonCode',
  z.enum([
    'same_object',
    'same_location_and_symptom',
    'shared_building_system',
    'shared_device',
    'same_root_cause',
    'duplicate_report',
    'distinct_problem',
    'staff_judgement',
  ]),
  'Why things were linked/unlinked.',
);

/** Every correlation link/unlink is explained (A-016). */
export const LinkExplanationSchema = component(
  'LinkExplanation',
  z.object({
    reasonCode: LinkReasonCodeSchema,
    summary: z.string().min(1).max(1000),
    confidence: z.number().min(0).max(1).nullable(),
    evidenceIds: z.array(EvidenceIdSchema),
    decidedBy: ActorRefSchema,
    decidedAt: UtcTimestampSchema,
  }),
  'Why a problem/case/incident link was made or removed.',
);
export type LinkExplanation = z.infer<typeof LinkExplanationSchema>;

export const IncidentSchema = component(
  'Incident',
  z.object({
    id: IncidentIdSchema,
    tenantId: TenantIdSchema,
    title: z.string().min(1).max(200),
    status: z.enum(['open', 'monitoring', 'resolved', 'cancelled']),
    scope: z.object({
      propertyId: PropertyIdSchema.nullable(),
      buildingId: BuildingIdSchema.nullable(),
      unitIds: z.array(UnitIdSchema),
      deviceIds: z.array(DeviceIdSchema),
      system: z
        .enum(['heating', 'hot_water', 'water', 'power', 'internet', 'access', 'elevator', 'other'])
        .nullable(),
    }),
    caseLinks: z.array(
      z.object({
        caseId: CaseIdSchema,
        explanation: LinkExplanationSchema,
        linkedAt: UtcTimestampSchema,
      }),
    ),
    rootCause: z.string().max(2000).nullable(),
    ownerTeam: TeamIdSchema.nullable(),
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
    resolvedAt: UtcTimestampSchema.nullable(),
  }),
  'A shared cause linking several cases (building system, device, provider outage).',
);
export type Incident = z.infer<typeof IncidentSchema>;

export const FollowupSchema = component(
  'Followup',
  z.object({
    id: FollowupIdSchema,
    caseId: CaseIdSchema,
    kind: z.enum([
      'check_status',
      'contact_guest',
      'verify_fix',
      'chase_vendor',
      'sla_check',
      'custom',
    ]),
    description: z.string().min(1).max(1000),
    dueAt: UtcTimestampSchema,
    status: z.enum(['scheduled', 'fired', 'completed', 'cancelled']),
    createdBy: ActorRefSchema,
    createdAt: UtcTimestampSchema,
    firedAt: UtcTimestampSchema.nullable(),
    jobId: JobIdSchema.nullable(),
  }),
  'A durable scheduled follow-up on a case (A-017).',
);
export type Followup = z.infer<typeof FollowupSchema>;
