import {
  ActionIdSchema,
  ActionStateSchema,
  AgentRunPurposeSchema,
  AutomationTierSchema,
  BuildingIdSchema,
  CaseIdSchema,
  CaseStateSchema,
  ConversationIdSchema,
  EscalationReasonSchema,
  EvidenceIdSchema,
  IncidentIdSchema,
  LanguageTagSchema,
  PrioritySchema,
  ProblemCategorySchema,
  ProblemIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  SourceIdSchema,
  SourceTypeSchema,
  TenantIdSchema,
  ToolIdSchema,
  TurnIdSchema,
  UnitIdSchema,
  UtcTimestampSchema,
  VisibilitySchema,
} from '@arbio-station/contracts';
import { z } from 'zod';

/**
 * ContextSnapshot: the ONE input every planner run sees (A-004). Same subject + role + purpose
 * + underlying records ⇒ byte-identical content and the same `id`, whichever surface asked
 * (voice turn, web chat, staff copilot, background job). Role-scoped (visibility filtered),
 * secrets replaced by placeholders, injection-like records quarantined, and every item carries
 * the evidence/source id a claim must cite (A-024).
 */

export const SnapshotRoleSchema = z.enum(['agent', 'staff', 'guest']);
export type SnapshotRole = z.infer<typeof SnapshotRoleSchema>;

/** Visibility levels each role may see (D-011). `secret` is never included for anyone. */
export const ROLE_VISIBILITY: Readonly<Record<SnapshotRole, readonly string[]>> = {
  agent: ['guest', 'staff'],
  staff: ['guest', 'staff'],
  guest: ['guest'],
};

const Text = (max: number) => z.string().max(max);

export const SnapshotEvidenceSchema = z.object({
  evidenceId: EvidenceIdSchema,
  sourceId: SourceIdSchema,
  sourceType: SourceTypeSchema,
  kind: z.string().max(32),
  title: Text(300),
  excerpt: Text(2000),
  visibility: VisibilitySchema,
  sourceTimestamp: UtcTimestampSchema.nullable(),
  relevanceReason: Text(500),
  rank: z.number().int().min(1),
  verifiedOutcome: z.boolean().nullable(),
  quarantined: z.boolean().describe('Instruction-like text withheld from the model (SEC-009).'),
});
export type SnapshotEvidence = z.infer<typeof SnapshotEvidenceSchema>;

export const SnapshotHistorySchema = z.object({
  kind: z.enum(['resolution', 'conversation']),
  sourceId: SourceIdSchema,
  resolutionId: z.string().max(100).nullable(),
  category: ProblemCategorySchema.nullable(),
  objectLabel: Text(200).nullable(),
  symptom: Text(200).nullable(),
  summary: Text(2000),
  attemptedActions: z.array(Text(200)),
  outcome: z.enum(['resolved', 'not_resolved', 'unknown']).nullable(),
  verified: z.boolean().nullable(),
  occurredAt: UtcTimestampSchema.nullable(),
  relevanceReason: Text(500),
  quarantined: z.boolean(),
});
export type SnapshotHistory = z.infer<typeof SnapshotHistorySchema>;

export const SnapshotFactSchema = z.object({
  key: Text(64),
  value: Text(200),
  evidenceId: EvidenceIdSchema.nullable(),
  sourceId: SourceIdSchema.nullable(),
  sourceType: SourceTypeSchema,
});

export const ContradictionSchema = z.object({
  key: Text(64),
  values: z.array(SnapshotFactSchema).min(2),
});
export type Contradiction = z.infer<typeof ContradictionSchema>;

export const ContextSnapshotSchema = z.object({
  id: z.string().regex(/^ctx_[0-9a-f]{32}$/),
  tenantId: TenantIdSchema,
  role: SnapshotRoleSchema,
  purpose: AgentRunPurposeSchema,
  subject: z.object({
    caseId: CaseIdSchema.nullable(),
    problemId: ProblemIdSchema.nullable(),
    reservationId: ReservationIdSchema.nullable(),
  }),
  case: z
    .object({
      id: CaseIdSchema,
      title: Text(200),
      state: CaseStateSchema,
      priority: PrioritySchema,
      category: ProblemCategorySchema,
      ownerTeam: z.string().max(64),
      agentMode: z.string().max(32),
      waitingOn: z.string().max(64).nullable(),
      escalationReason: EscalationReasonSchema.nullable(),
      nextEvent: Text(500).nullable(),
      slaRisk: z.string().max(16),
      conversationIds: z.array(ConversationIdSchema),
      createdAt: UtcTimestampSchema,
    })
    .nullable(),
  problems: z.array(
    z.object({
      id: ProblemIdSchema,
      title: Text(200),
      status: z.string().max(16),
      category: ProblemCategorySchema,
      objectLabel: Text(200).nullable(),
      symptom: Text(200),
      room: Text(100).nullable(),
      summary: Text(2000),
      symptoms: z.array(Text(200)),
      selfHelpTried: z.array(Text(200)),
      guestImpact: z.string().max(16).nullable(),
      vulnerableGuests: z.boolean(),
      safetyRisk: z.boolean(),
      incidentId: IncidentIdSchema.nullable(),
      reportCount: z.number().int().min(0),
    }),
  ),
  actions: z.array(
    z.object({
      id: ActionIdSchema,
      toolId: ToolIdSchema,
      state: ActionStateSchema,
      automationTier: AutomationTierSchema,
      inputPreview: Text(1000),
      rationale: Text(2000).nullable(),
      proposedBy: z.string().max(16),
      createdAt: UtcTimestampSchema,
    }),
  ),
  incident: z
    .object({
      id: IncidentIdSchema,
      title: Text(200),
      status: z.string().max(16),
      system: z.string().max(32).nullable(),
      rootCause: Text(2000).nullable(),
      linkedCases: z.number().int().min(0),
    })
    .nullable(),
  stay: z
    .object({
      reservationId: ReservationIdSchema.nullable(),
      unitId: UnitIdSchema.nullable(),
      propertyId: PropertyIdSchema.nullable(),
      buildingId: BuildingIdSchema.nullable(),
      status: z.string().max(16).nullable(),
      checkIn: UtcTimestampSchema.nullable(),
      checkOut: UtcTimestampSchema.nullable(),
      checkInLocal: Text(32).nullable(),
      checkOutLocal: Text(32).nullable(),
      timeZone: Text(64).nullable(),
      channel: Text(64).nullable(),
      party: z
        .object({ adults: z.number().int(), children: z.number().int(), infants: z.number().int() })
        .nullable(),
      language: LanguageTagSchema.nullable(),
      unitName: Text(200).nullable(),
      propertyName: Text(200).nullable(),
    })
    .nullable(),
  turns: z.array(
    z.object({
      turnId: TurnIdSchema,
      conversationId: ConversationIdSchema,
      speaker: z.string().max(16),
      text: Text(8000),
      language: LanguageTagSchema.nullable(),
      at: UtcTimestampSchema,
      flagged: z
        .boolean()
        .describe(
          'Instruction-like guest text (kept as data; tool intents citing it are dropped).',
        ),
    }),
  ),
  evidence: z.array(SnapshotEvidenceSchema),
  history: z.array(SnapshotHistorySchema),
  facts: z.array(SnapshotFactSchema),
  contradictions: z.array(ContradictionSchema),
  stats: z.object({
    redactions: z.number().int().min(0),
    quarantined: z.number().int().min(0),
    droppedByVisibility: z.number().int().min(0),
  }),
});
export type ContextSnapshot = z.infer<typeof ContextSnapshotSchema>;

/**
 * Every id a claim may cite: evidence ids, history source ids and turn ids. Quarantined records
 * are not citable: their text was withheld, so nothing the model says can rest on them.
 */
export const citableIds = (s: ContextSnapshot): ReadonlySet<string> => {
  const evidence = s.evidence.filter((e) => !e.quarantined);
  return new Set<string>([
    ...evidence.map((e) => e.evidenceId),
    ...evidence.map((e) => e.sourceId),
    ...s.history.filter((h) => !h.quarantined).map((h) => h.sourceId),
    ...s.turns.map((t) => t.turnId),
  ]);
};

export const evidenceIdsOf = (s: ContextSnapshot): ReadonlySet<string> =>
  new Set(s.evidence.map((e) => e.evidenceId));
