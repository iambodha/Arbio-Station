import { z } from 'zod';
import { ActionStateSchema } from '../action-state.js';
import { ActorRefSchema, StaffRoleSchema } from '../actor.js';
import {
  ActionIdSchema,
  AdapterIdSchema,
  ApprovalIdSchema,
  CaseIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  JobIdSchema,
  ProblemIdSchema,
  RunIdSchema,
  StaffIdSchema,
  TeamIdSchema,
  TenantIdSchema,
  ToolExecutionIdSchema,
  ToolIdSchema,
} from '../ids.js';
import { JsonObjectSchema, UtcTimestampSchema } from '../primitives.js';
import { component } from '../registry.js';
import { AdapterModeSchema } from '../runtime.js';
import { AutomationTierSchema, ExecutionProofSchema, ToolReceiptSchema } from '../tools.js';

export const ApproverRequirementSchema = component(
  'ApproverRequirement',
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('team'), team: TeamIdSchema }),
    z.object({ kind: z.literal('team_lead'), team: TeamIdSchema }),
    z.object({ kind: z.literal('role'), role: StaffRoleSchema }),
    z.object({ kind: z.literal('staff'), staffId: StaffIdSchema }),
    z.object({ kind: z.literal('finops_and_senior') }),
  ]),
  'Who must approve. Computed by the policy engine, never accepted from callers.',
);
export type ApproverRequirement = z.infer<typeof ApproverRequirementSchema>;

/** Output of the policy engine for one proposed action (A-006); also a policy.evaluated event. */
export const PolicyDecisionSchema = component(
  'PolicyDecision',
  z.object({
    decision: z.enum(['auto', 'needs_approval', 'forbidden']),
    tier: AutomationTierSchema,
    ruleId: z.string().min(1).max(100),
    policyVersion: z.string().min(1).max(64).describe('Exact policy version used (D-014).'),
    reason: z.string().min(1).max(1000),
    requiredApprover: ApproverRequirementSchema.nullable(),
    evaluatedAt: UtcTimestampSchema,
  }),
  'Policy verdict for an action: reasoning proposes, policy decides (A-006).',
);
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

export const ExecutionFailureSchema = component(
  'ExecutionFailure',
  z.object({
    code: z.string().min(1).max(100),
    message: z.string().max(1000).describe('Redacted; never provider secrets.'),
    retryable: z.boolean(),
  }),
  'Why an execution failed.',
);

export const ActionSchema = component(
  'Action',
  z.object({
    id: ActionIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema.nullable(),
    toolId: ToolIdSchema,
    toolVersion: z.number().int().min(1),
    input: JsonObjectSchema.describe(
      "Validated against the tool's inputSchema. Redacted in guest views.",
    ),
    inputPreview: z.string().max(1000).describe('Human-readable summary of the input.'),
    state: ActionStateSchema,
    automationTier: AutomationTierSchema,
    policy: PolicyDecisionSchema.nullable(),
    approvalId: ApprovalIdSchema.nullable(),
    proposedBy: ActorRefSchema,
    runId: RunIdSchema.nullable(),
    rationale: z.string().max(2000).nullable(),
    evidenceIds: z.array(EvidenceIdSchema),
    idempotencyKey: IdempotencyKeySchema,
    attempts: z.number().int().min(0),
    lastExecutionId: ToolExecutionIdSchema.nullable(),
    proof: ExecutionProofSchema.nullable().describe('Set iff state = confirmed.'),
    failure: ExecutionFailureSchema.nullable(),
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
  }),
  'A proposed/authorized/executed tool call on a case (A-008).',
);
export type Action = z.infer<typeof ActionSchema>;

export const ToolExecutionSchema = component(
  'ToolExecution',
  z.object({
    id: ToolExecutionIdSchema,
    tenantId: TenantIdSchema,
    actionId: ActionIdSchema,
    attempt: z.number().int().min(1),
    toolId: ToolIdSchema,
    adapterId: AdapterIdSchema,
    adapterMode: AdapterModeSchema,
    idempotencyKey: IdempotencyKeySchema.describe('Same for every attempt of one action (A-010).'),
    jobId: JobIdSchema.nullable(),
    status: z.enum(['started', 'provider_pending', 'confirmed', 'failed', 'unknown']),
    startedAt: UtcTimestampSchema,
    finishedAt: UtcTimestampSchema.nullable(),
    receipt: ToolReceiptSchema.nullable(),
    error: ExecutionFailureSchema.nullable(),
  }),
  'One attempt to run an action through an adapter.',
);
export type ToolExecution = z.infer<typeof ToolExecutionSchema>;

export const ApprovalStatusSchema = component(
  'ApprovalStatus',
  z.enum(['pending', 'approved', 'modified', 'rejected', 'taken_over', 'expired', 'cancelled']),
  'Approval status.',
);

export const ApprovalSchema = component(
  'Approval',
  z.object({
    id: ApprovalIdSchema,
    tenantId: TenantIdSchema,
    caseId: CaseIdSchema,
    actionId: ActionIdSchema,
    status: ApprovalStatusSchema,
    requiredApprover: ApproverRequirementSchema,
    requestedAt: UtcTimestampSchema,
    expiresAt: UtcTimestampSchema.nullable(),
    decision: z
      .object({
        outcome: z.enum(['approved', 'modified', 'rejected', 'taken_over']),
        decidedBy: StaffIdSchema,
        decidedAt: UtcTimestampSchema,
        note: z.string().max(2000).nullable(),
        modifiedInput: JsonObjectSchema.nullable(),
      })
      .nullable(),
  }),
  'A human approval gate on one action (A-019). Every decision is audited.',
);
export type Approval = z.infer<typeof ApprovalSchema>;
