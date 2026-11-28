import { z } from 'zod';
import { ActorRefSchema } from '../actor.js';
import { EscalationReasonSchema } from '../escalation.js';
import {
  ActionIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  EvidenceIdSchema,
  FeedbackIdSchema,
  ProblemIdSchema,
  ResolutionIdSchema,
  RunIdSchema,
  SourceIdSchema,
  TenantIdSchema,
  ToolIdSchema,
} from '../ids.js';
import {
  JsonObjectSchema,
  LanguageTagSchema,
  MoneySchema,
  UtcTimestampSchema,
} from '../primitives.js';
import { component } from '../registry.js';
import { PrioritySchema } from './case.js';

/** A tool call the planner wants (never executed by the planner; policy decides, A-006). */
export const ToolCallIntentSchema = component(
  'ToolCallIntent',
  z.object({
    toolId: ToolIdSchema,
    input: JsonObjectSchema,
    rationale: z.string().min(1).max(2000),
    evidenceIds: z.array(EvidenceIdSchema),
    expectedOutcome: z.string().min(1).max(500),
  }),
  'A proposed tool call inside a plan.',
);
export type ToolCallIntent = z.infer<typeof ToolCallIntentSchema>;

/** Typed planner output (A-002). Malformed plans are rejected; no free-text execution. */
export const PlanSchema = component(
  'Plan',
  z.object({
    problemUpdate: z
      .object({
        problemId: ProblemIdSchema.nullable(),
        summary: z.string().min(1).max(2000),
        factsChanged: z.array(z.string().max(100)),
        priority: PrioritySchema.nullable(),
      })
      .nullable(),
    evidenceNeeded: z.array(
      z.object({
        question: z.string().min(1).max(500),
        sourceTypes: z.array(z.string().max(64)),
      }),
    ),
    proposedActions: z.array(ToolCallIntentSchema),
    followups: z.array(
      z.object({
        kind: z.enum([
          'check_status',
          'contact_guest',
          'verify_fix',
          'chase_vendor',
          'sla_check',
          'custom',
        ]),
        dueInMinutes: z.number().int().min(1),
        description: z.string().min(1).max(500),
      }),
    ),
    confidence: z.number().min(0).max(1),
    humanReason: EscalationReasonSchema.nullable().describe('Set when the plan hands off (A-020).'),
    humanReasonDetail: z.string().max(2000).nullable(),
    guestReply: z
      .object({ text: z.string().min(1).max(2000), language: LanguageTagSchema })
      .nullable()
      .describe('What to say to the guest (guest-safe; templates/disclosure enforced).'),
  }),
  'Typed output of the one central planner (A-002).',
);
export type Plan = z.infer<typeof PlanSchema>;

export const AgentRunPurposeSchema = component(
  'AgentRunPurpose',
  z.enum([
    'plan',
    'investigate',
    'compare_options',
    'draft_guest_reply',
    'retry_vendor',
    'schedule_followup',
    'escalate',
    'verify',
    'answer_question',
  ]),
  'Why a run was started (S-011 instructions map here).',
);
export type AgentRunPurpose = z.infer<typeof AgentRunPurposeSchema>;

export const AgentRunStatusSchema = component(
  'AgentRunStatus',
  z.enum(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled']),
  'Agent run status.',
);

export const AgentRunSchema = component(
  'AgentRun',
  z.object({
    id: RunIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema.nullable(),
    conversationId: ConversationIdSchema.nullable(),
    purpose: AgentRunPurposeSchema,
    trigger: z.object({
      kind: z.enum([
        'turn_accepted',
        'staff_instruction',
        'copilot_message',
        'followup_due',
        'external_event',
        'detector',
        'approval_decided',
        'execution_outcome',
        'manual',
      ]),
      ref: z.string().max(200).nullable(),
    }),
    status: AgentRunStatusSchema,
    plannerId: z
      .string()
      .min(1)
      .max(100)
      .describe('"llm:<provider>/<model>" or "rules@1" (fallback).'),
    degraded: z.boolean().describe('True when the rule fallback ran instead of the LLM (A-003).'),
    degradedReason: z.string().max(500).nullable(),
    model: z
      .object({
        provider: z.string().max(64),
        model: z.string().max(100),
        version: z.string().max(64).nullable(),
      })
      .nullable(),
    promptTemplateId: z.string().max(100).nullable(),
    policyVersion: z.string().max(64).nullable(),
    contextSnapshotId: z.string().max(100).nullable(),
    budget: z.object({
      maxModelCalls: z.number().int().min(0),
      maxToolCalls: z.number().int().min(0),
      maxCost: MoneySchema.nullable(),
      wallClockMs: z.number().int().min(0),
    }),
    usage: z.object({
      modelCalls: z.number().int().min(0),
      toolCalls: z.number().int().min(0),
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      cost: MoneySchema.nullable(),
    }),
    instruction: z.string().max(4000).nullable().describe('Staff instruction (S-011), if any.'),
    requestedBy: ActorRefSchema,
    createdAt: UtcTimestampSchema,
    startedAt: UtcTimestampSchema.nullable(),
    finishedAt: UtcTimestampSchema.nullable(),
    outcome: z.object({
      summary: z.string().max(2000).nullable(),
      plan: PlanSchema.nullable(),
      proposedActionIds: z.array(ActionIdSchema),
      error: z.object({ code: z.string(), message: z.string().max(1000) }).nullable(),
    }),
  }),
  'One run of the central planner (O-002 trace header).',
);
export type AgentRun = z.infer<typeof AgentRunSchema>;

export const AgentRunStepSchema = component(
  'AgentRunStep',
  z.object({
    seq: z.number().int().min(1),
    kind: z.enum([
      'context_assembled',
      'retrieval',
      'model_call',
      'tool_proposed',
      'policy_checked',
      'tool_result',
      'message',
      'clarification',
      'budget',
      'error',
    ]),
    startedAt: UtcTimestampSchema,
    durationMs: z.number().int().min(0).nullable(),
    summary: z.string().min(1).max(1000).describe('Understandable progress line (S-009).'),
    refs: z.object({
      evidenceIds: z.array(EvidenceIdSchema),
      sourceIds: z.array(SourceIdSchema),
      actionIds: z.array(ActionIdSchema),
      toolId: ToolIdSchema.nullable(),
    }),
    detail: JsonObjectSchema.nullable().describe(
      'Redacted structured detail (tokens, latency, ...).',
    ),
  }),
  'One step of an agent run trace.',
);
export type AgentRunStep = z.infer<typeof AgentRunStepSchema>;

export const ResolutionSchema = component(
  'Resolution',
  z.object({
    id: ResolutionIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema,
    verdict: z.enum(['resolved', 'not_resolved', 'unverifiable']),
    method: z.enum([
      'provider_confirmation',
      'guest_confirmation',
      'sensor_reading',
      'staff_verification',
      'human_override',
    ]),
    verifierId: z.string().min(1).max(100),
    summary: z.string().min(1).max(2000),
    evidenceIds: z.array(EvidenceIdSchema),
    actionIds: z.array(ActionIdSchema).describe('Actions attempted for this problem.'),
    verifiedBy: ActorRefSchema,
    verifiedAt: UtcTimestampSchema,
    cost: MoneySchema.nullable(),
    timeToResolveMinutes: z.number().int().min(0).nullable(),
  }),
  'A verified (or explicitly overridden) outcome of a problem (A-021, D-006).',
);
export type Resolution = z.infer<typeof ResolutionSchema>;

export const FeedbackTargetSchema = component(
  'FeedbackTarget',
  z.object({
    kind: z.enum([
      'run',
      'plan',
      'action',
      'approval',
      'message',
      'evidence_link',
      'case_brief',
      'resolution',
    ]),
    id: z.string().min(1).max(100),
  }),
  'What a feedback item is about.',
);

export const FeedbackCategorySchema = component(
  'FeedbackCategory',
  z.enum([
    'wrong_fact',
    'wrong_action',
    'wrong_priority',
    'bad_source',
    'missing_context',
    'tone',
    'policy_concern',
    'praise',
    'other',
  ]),
  'Kind of staff correction.',
);

export const FeedbackSchema = component(
  'Feedback',
  z.object({
    id: FeedbackIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema.nullable(),
    runId: RunIdSchema.nullable(),
    target: FeedbackTargetSchema,
    category: FeedbackCategorySchema,
    originalRecommendation: z.string().max(4000).nullable(),
    correction: z.string().min(1).max(4000),
    rationale: z.string().min(1).max(4000),
    createdBy: ActorRefSchema,
    createdAt: UtcTimestampSchema,
    laterOutcome: z
      .object({
        resolutionId: ResolutionIdSchema.nullable(),
        note: z.string().max(2000).nullable(),
        recordedAt: UtcTimestampSchema,
      })
      .nullable(),
  }),
  'Structured staff correction (D-015). Retrievable as experience; NEVER changes authorization (A-023).',
);
export type Feedback = z.infer<typeof FeedbackSchema>;
