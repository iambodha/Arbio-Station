import {
  type Action,
  type Actor,
  type ApprovalCard,
  ApprovalCardSchema,
  type ApproverRequirement,
  type AutomationTier,
  actorRefOf,
  type Case,
  type EvidenceItem,
  hasScopes,
  type Money,
  type PolicyDecision,
  PolicyDecisionSchema,
  type RequestContext,
  SCOPES,
  type Scope,
  TOOL_CATALOGUE,
  type ToolDef,
} from '@arbio-station/contracts';
import {
  ACTION_POLICY,
  ActionTypeSchema,
  NEVER_AUTO_ACTION_TYPES,
  OperationsError,
} from '@arbio-station/tickets';

export const APPROVAL_EXPIRY_MS = {
  default: 24 * 3600000,
  payments: 8 * 3600000,
  locks: 15 * 60000,
} as const;
export const approvalExpiry = (tool: ToolDef, now: string): string =>
  new Date(
    Date.parse(now) +
      (APPROVAL_EXPIRY_MS[tool.capability as keyof typeof APPROVAL_EXPIRY_MS] ??
        APPROVAL_EXPIRY_MS.default),
  ).toISOString();

export const POLICY_VERSION = 'operations@1';
const STAFF_MEMBER: readonly Scope[] = [
  'system:read',
  'me:read',
  'conversations:create',
  'conversations:read',
  'conversations:write',
  'conversations:identity',
  'conversations:handoff',
  'cases:read',
  'cases:write',
  'cases:resolve',
  'cases:escalate',
  'problems:read',
  'problems:write',
  'incidents:read',
  'actions:read',
  'actions:propose',
  'actions:assert',
  'approvals:read',
  'approvals:decide',
  'tools:read',
  'agent:run',
  'agent:read',
  'evidence:read',
  'history:read',
  'feedback:write',
  'followups:read',
  'followups:write',
  'properties:read',
  'reservations:read',
  'integrations:read',
];
const LEAD: readonly Scope[] = [
  'approvals:decide',
  'incidents:write',
  'guest_links:issue',
  'feedback:read',
  'learning:read',
];
const MANAGER: readonly Scope[] = ['learning:manage', 'audit:read', 'evidence:read_restricted'];
/**
 * Guests: their own portal scopes plus their own conversations (web chat / voice with the guest
 * bearer, contract createConversation). The conversations service limits every read and write
 * to the token's reservation.
 */
const GUEST: readonly Scope[] = [
  ...SCOPES.filter((s) => s.startsWith('guest:')),
  'conversations:create',
  'conversations:read',
  'conversations:write',
  'conversations:handoff',
];
const AGENT: readonly Scope[] = [
  'cases:read',
  'cases:write',
  'cases:escalate',
  'problems:read',
  'problems:write',
  'incidents:read',
  'actions:read',
  'actions:propose',
  'agent:read',
  'evidence:read',
  'history:read',
  'followups:read',
  'followups:write',
  'tools:read',
  'properties:read',
  'reservations:read',
];

/** Explicit server-side role matrix; service and external actors never inherit staff scopes. */
export const scopesFor = (principal: Actor): Scope[] => {
  switch (principal.kind) {
    case 'guest':
      return [...GUEST];
    case 'agent':
      return [...AGENT];
    case 'staff': {
      const scopes = new Set<Scope>(STAFF_MEMBER);
      if (principal.roles.some((r) => ['lead', 'senior', 'manager', 'admin'].includes(r)))
        for (const s of LEAD) scopes.add(s);
      if (principal.roles.some((r) => ['manager', 'admin'].includes(r)))
        for (const s of MANAGER) scopes.add(s);
      // Admin is operational administration, not an intake key, guest credential or job runner.
      if (principal.roles.includes('admin')) scopes.add('demo:control');
      return [...scopes];
    }
    case 'service':
      return principal.serviceId === 'worker'
        ? [...AGENT, 'actions:operate', 'cases:resolve', 'intake:provider_callbacks']
        : ['conversations:create', 'conversations:write', 'conversations:read', 'intake:messages'];
    case 'system':
      // The job runner works agent_step work items, i.e. starts the central planner's runs.
      return principal.component === 'job_runner'
        ? [...AGENT, 'actions:operate', 'cases:resolve', 'agent:run']
        : principal.component === 'detector'
          ? ['intake:devices', 'cases:read', 'problems:read']
          : principal.component === 'scheduler'
            ? ['followups:read', 'followups:write', 'cases:read', 'agent:run']
            : principal.component === 'importer'
              ? ['intake:events', 'intake:pms']
              : [];
    case 'external':
      return principal.partyKind === 'pms'
        ? ['intake:pms']
        : principal.partyKind === 'device'
          ? ['intake:devices']
          : ['intake:provider_callbacks'];
  }
};

const TIER_ORDER: readonly AutomationTier[] = [
  'safe_auto',
  'auto_notify',
  'approval',
  'human_only',
  'forbidden',
];
const stricter = (a: AutomationTier, b: AutomationTier): AutomationTier =>
  TIER_ORDER.indexOf(a) > TIER_ORDER.indexOf(b) ? a : b;
export interface AuthorizationInput {
  readonly tool: ToolDef;
  readonly input: unknown;
  readonly case: Case;
  /** Trusted regional/consent facts, supplied by the evidence/policy adapter, never a planner. */
  readonly facts?: {
    readonly regionTeam?: string;
    readonly guestExperienceOnDuty?: boolean;
    readonly ownerConsentGranted?: boolean;
    readonly ownerBudgetEur?: number;
  };
}

/** Pure verdict. CaseService persists policy.evaluated atomically, including denied proposals. */
export const authorize = (
  ctx: RequestContext,
  request: AuthorizationInput,
  now = new Date().toISOString(),
): PolicyDecision => {
  const { tool, case: c } = request;
  const deny = (reason: string) =>
    PolicyDecisionSchema.parse({
      decision: 'forbidden',
      tier: 'forbidden',
      ruleId: `${tool.id}:deny`,
      policyVersion: POLICY_VERSION,
      reason,
      requiredApprover: null,
      evaluatedAt: now,
    });
  if (c.tenantId !== ctx.tenantId || !hasScopes(ctx, tool.requiredScopes))
    return deny('Tenant or required scope mismatch.');
  const parsed = tool.inputSchema.safeParse(request.input);
  if (!parsed.success) return deny('Tool input failed validation.');
  const input = parsed.data as Record<string, unknown>;
  if (
    typeof input.reservationId === 'string' &&
    !c.scope.reservationIds.includes(input.reservationId)
  )
    return deny('Action targets another reservation.');
  if (ctx.actor.kind === 'guest')
    return deny('Guests submit requests; they do not authorize operational tools.');
  const catalogue = TOOL_CATALOGUE.find((t) => t.toolId === tool.id);
  const actionType = ActionTypeSchema.safeParse(catalogue?.legacyActionType ?? tool.id);
  const rule = actionType.success ? ACTION_POLICY[actionType.data] : null;
  const baseTier = rule?.tier === 'one_tap' ? 'approval' : (rule?.tier ?? tool.automationTier);
  let tier = stricter(
    stricter(tool.automationTier, baseTier),
    catalogue?.defaultTier ?? tool.automationTier,
  );
  if (c.agentMode !== 'autonomous') tier = stricter(tier, 'approval');
  if (c.state === 'needs_human' || c.category === 'safety') tier = stricter(tier, 'approval');
  if (actionType.success && NEVER_AUTO_ACTION_TYPES.includes(actionType.data))
    tier = stricter(tier, 'approval');
  if (['resolved', 'failed', 'cancelled'].includes(c.state)) return deny('Case is terminal.');
  if (tier === 'forbidden') return deny('This tool is forbidden by policy.');
  const amount = typeof input.amountEur === 'number' ? input.amountEur : null;
  if (rule?.needsAmount && (amount === null || !Number.isFinite(amount) || amount < 0))
    return deny('A valid amount in EUR is required.');
  let approver: ApproverRequirement | null = null;
  const regional = request.facts?.regionTeam;
  switch (rule?.approver.kind) {
    case 'team':
      approver = { kind: 'team', team: rule.approver.team };
      break;
    case 'region_pm':
    case 'region_pm_lead':
      if (!regional)
        return deny('Regional responsibility is unknown; human policy review required.');
      approver = {
        kind: rule.approver.kind === 'region_pm' ? 'team' : 'team_lead',
        team: regional,
      };
      break;
    case 'compensation_ladder':
      approver =
        (amount ?? 0) <= 100
          ? { kind: 'team', team: 'guest_comm_de_at' }
          : (amount ?? 0) <= 500
            ? { kind: 'team', team: 'guest_experience' }
            : { kind: 'finops_and_senior' };
      break;
    case 'on_duty_guest_experience_else_pm_lead':
      if (request.facts?.guestExperienceOnDuty === undefined || !regional)
        return deny('Duty schedule and region are required.');
      approver = request.facts.guestExperienceOnDuty
        ? { kind: 'team', team: 'guest_experience' }
        : { kind: 'team_lead', team: regional };
      break;
    default:
      break;
  }
  if (rule && rule.ownerConsent !== 'never') {
    const budget = request.facts?.ownerBudgetEur;
    if (
      (rule.ownerConsent === 'always' || budget === undefined || (amount ?? 0) > budget) &&
      !request.facts?.ownerConsentGranted
    )
      return deny('Written owner consent is required before authorization.');
  }
  const needsApproval = tier === 'approval' || tier === 'human_only';
  return PolicyDecisionSchema.parse({
    decision: needsApproval ? 'needs_approval' : 'auto',
    tier,
    ruleId: `${tool.id}:${tier}`,
    policyVersion: POLICY_VERSION,
    reason: rule?.why ?? `Registered tool policy: ${tier}.`,
    requiredApprover: needsApproval
      ? (approver ?? { kind: 'team_lead', team: c.owner.team })
      : null,
    evaluatedAt: now,
  });
};

export interface ApprovalCardInput {
  readonly approvalId: string;
  readonly action: Action;
  readonly case: Case;
  readonly policy: PolicyDecision;
  readonly impact: ApprovalCard['impact'];
  readonly evidence: EvidenceItem[];
  readonly alternatives: ApprovalCard['alternatives'];
  readonly cost: Money | null;
  readonly expiresAt: string;
}
export const approvalCard = (
  ctx: RequestContext,
  input: ApprovalCardInput,
  now = new Date().toISOString(),
): ApprovalCard => {
  if (
    input.case.tenantId !== ctx.tenantId ||
    input.action.caseId !== input.case.id ||
    input.action.tenantId !== ctx.tenantId ||
    !hasScopes(ctx, ['approvals:read'])
  )
    throw new OperationsError('forbidden', 'Approval card outside authorized case');
  if (!input.policy.requiredApprover || input.policy.decision !== 'needs_approval')
    throw new OperationsError('validation_failed', 'Approval not required');
  if (input.expiresAt <= now)
    throw new OperationsError('validation_failed', 'Approval must expire in the future');
  return ApprovalCardSchema.parse({
    approvalId: input.approvalId,
    status: 'pending',
    caseId: input.case.id,
    caseTitle: input.case.title,
    priority: input.case.priority,
    action: {
      actionId: input.action.id,
      toolId: input.action.toolId,
      label: input.action.toolId,
      preview: input.action.inputPreview,
      input: input.action.input,
      automationTier: input.policy.tier,
    },
    recommendation: {
      text: input.action.rationale ?? 'Review this proposed action.',
      confidence: null,
      runId: input.action.runId,
    },
    impact: input.impact,
    cost: input.cost,
    policy: input.policy,
    evidence: input.evidence.slice(0, 10),
    alternatives: input.alternatives,
    consequenceIfIgnored: 'The action will not execute without approval.',
    requiredApprover: input.policy.requiredApprover,
    expiresAt: input.expiresAt,
    createdAt: now,
  });
};

export const mayApprove = (ctx: RequestContext, requirement: ApproverRequirement): boolean => {
  if (ctx.actor.kind !== 'staff' || !hasScopes(ctx, ['approvals:decide'])) return false;
  const a = ctx.actor;
  switch (requirement.kind) {
    case 'staff':
      return a.staffId === requirement.staffId;
    case 'team':
      return a.team === requirement.team;
    case 'team_lead':
      return (
        a.team === requirement.team && a.roles.some((r) => ['lead', 'manager', 'admin'].includes(r))
      );
    case 'role':
      return a.roles.includes(requirement.role);
    // CaseService records partial votes; the core requires two different people.
    case 'finops_and_senior':
      return a.team === 'finops' || a.roles.includes('senior');
  }
};

export const policyActorOf = (ctx: RequestContext) => actorRefOf(ctx.actor);
