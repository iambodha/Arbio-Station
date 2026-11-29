import { z } from 'zod';
import { ActionStateSchema } from '../action-state.js';
import { ActorRefSchema } from '../actor.js';
import { AgentModeSchema, CaseStateSchema, WaitingOnSchema } from '../case-state.js';
import {
  ActionSchema,
  ApprovalStatusSchema,
  ApproverRequirementSchema,
  PolicyDecisionSchema,
} from '../entities/action.js';
import {
  AgentRunPurposeSchema,
  AgentRunSchema,
  AgentRunStatusSchema,
  AgentRunStepSchema,
  PlanSchema,
} from '../entities/agent.js';
import {
  CaseSchema,
  IncidentSchema,
  NextEventSchema,
  PrioritySchema,
  ProblemCategorySchema,
  ProblemSchema,
  SlaRiskSchema,
  SubticketSchema,
} from '../entities/case.js';
import {
  ConversationChannelSchema,
  ConversationSchema,
  ConversationTurnSchema,
} from '../entities/conversation.js';
import { SourceSchema, SourceTypeSchema, VisibilitySchema } from '../entities/evidence.js';
import { GuestSchema, PropertySchema, ReservationSchema, UnitSchema } from '../entities/stay.js';
import { EscalationReasonSchema } from '../escalation.js';
import {
  ActionIdSchema,
  ApprovalIdSchema,
  CaseIdSchema,
  EvidenceIdSchema,
  IncidentIdSchema,
  ProblemIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  RunIdSchema,
  SourceIdSchema,
  StaffIdSchema,
  TeamIdSchema,
  ToolIdSchema,
  UnitIdSchema,
} from '../ids.js';
import { pageOf } from '../pagination.js';
import { JsonObjectSchema, MoneySchema, UtcTimestampSchema } from '../primitives.js';
import { component } from '../registry.js';
import { AutomationTierSchema } from '../tools.js';
import { StayStageSchema } from './guest.js';

/** What the agent is doing on a case right now (S-002 "AI state"). */
export const AiStateSchema = component(
  'AiState',
  z.enum([
    'working',
    'waiting_on_tool',
    'awaiting_approval',
    'needs_human',
    'idle',
    'paused_by_human',
    'degraded',
  ]),
  'Agent state on a case, for the operations table.',
);
export type AiState = z.infer<typeof AiStateSchema>;

/** One row of the virtualized operations table (S-001/S-002). Flat and cheap to render. */
export const OperationsRowSchema = component(
  'OperationsRow',
  z.object({
    caseId: CaseIdSchema,
    title: z.string().max(200),
    escalationReason: EscalationReasonSchema.nullable().optional(),
    channel: ConversationChannelSchema.nullable()
      .optional()
      .describe(
        'Channel of the case primary conversation (the first id in case.conversationIds); null when none is linked. Not the latest linked conversation.',
      ),
    primaryProblemId: ProblemIdSchema,
    problemCount: z.number().int().min(1),
    category: ProblemCategorySchema,
    property: z.object({ id: PropertyIdSchema, name: z.string().max(200) }).nullable(),
    unit: z.object({ id: UnitIdSchema, name: z.string().max(200) }).nullable(),
    guest: z
      .object({
        reservationId: ReservationIdSchema,
        displayName: z.string().max(200),
        stayLabel: z.string().max(100).describe('e.g. "28 Nov – 2 Dec".'),
        stage: StayStageSchema,
      })
      .nullable(),
    priority: PrioritySchema,
    state: CaseStateSchema,
    aiState: AiStateSchema,
    nextAction: z
      .object({
        label: z.string().max(200),
        actor: z.enum(['agent', 'staff', 'guest', 'external']),
        dueAt: UtcTimestampSchema.nullable(),
      })
      .nullable(),
    waitingOn: WaitingOnSchema.nullable(),
    sla: z.object({ dueAt: UtcTimestampSchema.nullable(), risk: SlaRiskSchema }),
    owningTeam: TeamIdSchema,
    assignee: z.object({ staffId: StaffIdSchema, displayName: z.string().max(200) }).nullable(),
    confidence: z.number().min(0).max(1).nullable().describe('Latest plan confidence.'),
    incidentId: IncidentIdSchema.nullable(),
    pendingApprovals: z.number().int().min(0),
    updatedAt: UtcTimestampSchema,
    version: z.number().int().min(1),
  }),
  'Operations-table row (S-001/S-002).',
);
export type OperationsRow = z.infer<typeof OperationsRowSchema>;

export const OperationsViewSchema = component(
  'OperationsView',
  z.enum([
    'all',
    'needs_me',
    'ai_managing',
    'waiting',
    'sla_risk',
    'needs_human',
    'recently_resolved',
  ]),
  'Built-in saved filters (S-003).',
);

export const OperationsSortSchema = component(
  'OperationsSort',
  z.enum(['priority', 'sla', 'updated', 'created', 'confidence', 'property', 'title']),
  'Sort key of the operations table.',
);

/** Ranked evidence item for the LEFT panel (S-005). */
export const EvidenceItemSchema = component(
  'EvidenceItem',
  z.object({
    evidenceId: EvidenceIdSchema,
    sourceId: SourceIdSchema,
    sourceType: SourceTypeSchema,
    kind: z
      .enum([
        'conversation',
        'contact',
        'repair',
        'incident',
        'resolution',
        'policy',
        'knowledge',
        'other',
      ])
      .describe('LEFT-panel grouping.'),
    title: z.string().max(300),
    excerpt: z.string().max(2000),
    relevanceReason: z.string().max(500),
    score: z.number().nullable(),
    rank: z.number().int().min(1),
    visibility: VisibilitySchema,
    sourceTimestamp: UtcTimestampSchema.nullable(),
    verifiedOutcome: z.boolean().nullable().describe('For resolutions: was the outcome verified.'),
  }),
  'One ranked evidence item with its source link (S-005/S-006).',
);
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const TimelineItemSchema = component(
  'TimelineItem',
  z.object({
    id: z.string().min(1).max(100).describe('Event id (or turn id) this item renders.'),
    at: UtcTimestampSchema,
    kind: z.enum([
      'message',
      'state_change',
      'plan',
      'action',
      'approval',
      'receipt',
      'verification',
      'note',
      'link',
      'handoff',
      'followup',
      'external',
    ]),
    actor: ActorRefSchema,
    onBehalfOf: ActorRefSchema.nullable().describe(
      'Human owner when the agent acted for them (S-013).',
    ),
    title: z.string().max(300),
    detail: z.string().max(4000).nullable(),
    refs: z.object({
      eventType: z.string().max(100).nullable(),
      turnId: z.string().max(100).nullable(),
      actionId: ActionIdSchema.nullable(),
      approvalId: ApprovalIdSchema.nullable(),
      runId: RunIdSchema.nullable(),
      evidenceIds: z.array(EvidenceIdSchema),
    }),
  }),
  'One entry of the authoritative case timeline (S-007).',
);
export type TimelineItem = z.infer<typeof TimelineItemSchema>;

export const ApprovalCardSchema = component(
  'ApprovalCard',
  z.object({
    canTakeOver: z
      .boolean()
      .optional()
      .describe(
        'Explicit permission for the approval take-over operation. Absent means not granted.',
      ),
    allowedDecisions: z.array(z.enum(['approve', 'modify', 'reject'])).optional(),
    editableFields: z
      .array(
        z.object({
          key: z.string().min(1),
          label: z.string(),
          kind: z.enum(['text', 'datetime', 'money', 'select']),
          value: z.string(),
          options: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    approvalId: ApprovalIdSchema,
    status: ApprovalStatusSchema,
    caseId: CaseIdSchema,
    caseTitle: z.string().max(200),
    priority: PrioritySchema,
    action: z.object({
      actionId: ActionIdSchema,
      toolId: ToolIdSchema,
      label: z.string().max(200),
      preview: z.string().max(2000).describe('Human-readable preview of exactly what will happen.'),
      input: JsonObjectSchema,
      automationTier: AutomationTierSchema,
    }),
    recommendation: z.object({
      text: z.string().max(2000),
      confidence: z.number().min(0).max(1).nullable(),
      runId: RunIdSchema.nullable(),
    }),
    impact: z
      .object({
        summary: z.string().max(1000),
        guestFacing: z.boolean(),
        reversible: z.boolean(),
        affectedReservations: z.number().int().min(0),
        risk: z.enum(['low', 'medium', 'high']),
      })
      .nullable(),
    cost: MoneySchema.nullable(),
    policy: PolicyDecisionSchema,
    evidence: z.array(EvidenceItemSchema).max(10),
    alternatives: z.array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().max(200),
        toolId: ToolIdSchema.nullable(),
        preview: z.string().max(1000),
        cost: MoneySchema.nullable(),
      }),
    ),
    consequenceIfIgnored: z.string().max(1000).nullable(),
    requiredApprover: ApproverRequirementSchema,
    expiresAt: UtcTimestampSchema.nullable(),
    createdAt: UtcTimestampSchema,
  }),
  'Everything needed to decide without reading the raw trace (A-019): action, impact, evidence, policy reason, alternatives, cost, expiration.',
);
export type ApprovalCard = z.infer<typeof ApprovalCardSchema>;

export const ActionViewSchema = component(
  'ActionView',
  z.object({
    action: ActionSchema,
    label: z.string().max(200),
    approvalId: ApprovalIdSchema.nullable(),
    lastReceiptAt: UtcTimestampSchema.nullable(),
  }),
  'Action as shown in the workspace (MIDDLE panel pending actions and receipts).',
);

export const AgentRunSummarySchema = component(
  'AgentRunSummary',
  z.object({
    runId: RunIdSchema,
    purpose: AgentRunPurposeSchema,
    status: AgentRunStatusSchema,
    plannerId: z.string().max(100),
    degraded: z.boolean(),
    summary: z.string().max(2000).nullable(),
    startedAt: UtcTimestampSchema.nullable(),
    finishedAt: UtcTimestampSchema.nullable(),
  }),
  'Compact agent-run info.',
);
export type AgentRunSummary = z.infer<typeof AgentRunSummarySchema>;

export const AgentRunViewSchema = component(
  'AgentRunView',
  z.object({
    run: AgentRunSchema,
    steps: z.array(AgentRunStepSchema),
    evidence: z.array(EvidenceItemSchema).describe('Context the run used, with provenance.'),
  }),
  'Full run trace (O-002): model/version, prompt template, context sources, tool calls, tokens, latency, outcome.',
);
export type AgentRunView = z.infer<typeof AgentRunViewSchema>;

/** Initial payload of the 3-panel case workspace (S-004/S-007): renders without extra calls. */
export const CaseWorkspaceSchema = component(
  'CaseWorkspace',
  z.object({
    operationsRow: OperationsRowSchema.optional(),
    allowedCommands: z
      .array(z.enum(['claim', 'release', 'escalate', 'takeOver', 'handBack']))
      .optional(),
    case: CaseSchema,
    brief: z
      .object({
        summary: z.string().max(4000),
        generatedAt: UtcTimestampSchema,
        runId: RunIdSchema.nullable(),
        confidence: z.number().min(0).max(1).nullable(),
      })
      .nullable()
      .describe('AI case brief.'),
    problems: z.array(ProblemSchema),
    subtickets: z.array(SubticketSchema),
    stay: z
      .object({
        reservation: ReservationSchema,
        guest: GuestSchema.nullable(),
        unit: UnitSchema.nullable(),
        property: PropertySchema.nullable(),
      })
      .nullable(),
    conversations: z.array(ConversationSchema),
    recentTurns: z
      .array(ConversationTurnSchema)
      .describe('Latest turns across linked conversations.'),
    timeline: pageOf(TimelineItemSchema),
    planRunId: RunIdSchema.optional().describe(
      'Run that produced the current plan. Use this run id for feedback on plan steps; omit when unknown.',
    ),
    plan: PlanSchema.nullable(),
    actions: z.array(ActionViewSchema),
    approvals: z.array(ApprovalCardSchema),
    evidence: pageOf(EvidenceItemSchema),
    incident: IncidentSchema.nullable(),
    agent: z.object({
      mode: AgentModeSchema,
      activeRunId: RunIdSchema.nullable(),
      lastRun: AgentRunSummarySchema.nullable(),
    }),
    nextEvent: NextEventSchema.nullable(),
  }),
  'Case workspace payload: LEFT evidence, MIDDLE case/timeline/plan/actions, RIGHT agent state.',
);
export type CaseWorkspace = z.infer<typeof CaseWorkspaceSchema>;

/** GET /v1/sources/{sourceId}: the original record plus provenance (D-013, S-006). */
export const EvidenceSourceSchema = component(
  'EvidenceSource',
  z.object({
    source: SourceSchema,
    provenance: z.object({
      system: SourceSchema.shape.system,
      externalRef: z.string().max(300).nullable(),
      importedAt: UtcTimestampSchema,
      importRunId: z.string().max(100).nullable(),
      contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      version: z.number().int().min(1),
      supersededBy: SourceIdSchema.nullable(),
    }),
    content: z.discriminatedUnion('format', [
      z.object({ format: z.literal('text'), text: z.string().max(100_000) }),
      z.object({
        format: z.literal('messages'),
        messages: z.array(
          z.object({
            at: UtcTimestampSchema.nullable(),
            author: z.enum(['guest', 'staff', 'agent', 'external', 'system']),
            authorName: z.string().max(200).nullable(),
            text: z.string().max(20_000),
          }),
        ),
      }),
      z.object({
        format: z.literal('record'),
        fields: z.array(z.object({ label: z.string().max(200), value: z.string().max(5000) })),
      }),
    ]),
    redactions: z.array(
      z.object({
        path: z.string().max(300),
        reason: z.enum(['secret', 'pii', 'restricted']),
      }),
    ),
    linkedCaseIds: z.array(CaseIdSchema),
  }),
  'An original source record with provenance; secrets are always redacted.',
);
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

/** Guest-safe action status for conversation streams and guest views. */
export const GuestActionNoticeSchema = component(
  'GuestActionNotice',
  z.object({
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    state: ActionStateSchema,
    guestSummary: z
      .string()
      .max(500)
      .describe('Template-rendered, localized; never tool ids, vendor names or amounts.'),
    at: UtcTimestampSchema,
  }),
  'What the guest may know about an action.',
);
export type GuestActionNotice = z.infer<typeof GuestActionNoticeSchema>;

export const HistoricalResolutionHitSchema = component(
  'HistoricalResolutionHit',
  z.object({
    sourceId: SourceIdSchema,
    resolutionId: z.string().max(100).nullable().describe('Station Resolution id when one exists.'),
    signature: z.object({
      category: ProblemCategorySchema,
      objectLabel: z.string().max(200).nullable(),
      symptom: z.string().max(200),
    }),
    propertyId: PropertyIdSchema.nullable(),
    unitId: UnitIdSchema.nullable(),
    summary: z.string().max(2000),
    attemptedActions: z.array(z.string().max(200)),
    outcome: z.enum(['resolved', 'not_resolved', 'unknown']),
    verified: z.boolean(),
    occurredAt: UtcTimestampSchema,
    timeToResolveMinutes: z.number().int().min(0).nullable(),
    cost: MoneySchema.nullable(),
    score: z.number(),
    relevanceReason: z.string().max(500),
  }),
  'A similar past resolution (D-006, A-022).',
);
export type HistoricalResolutionHit = z.infer<typeof HistoricalResolutionHitSchema>;

export const HistoricalConversationHitSchema = component(
  'HistoricalConversationHit',
  z.object({
    sourceId: SourceIdSchema,
    channel: z.string().max(64),
    reservationId: ReservationIdSchema.nullable(),
    propertyId: PropertyIdSchema.nullable(),
    startedAt: UtcTimestampSchema.nullable(),
    summary: z.string().max(2000),
    excerpt: z.string().max(2000),
    score: z.number(),
    relevanceReason: z.string().max(500),
  }),
  'A past conversation matching a history search.',
);
export type HistoricalConversationHit = z.infer<typeof HistoricalConversationHitSchema>;
