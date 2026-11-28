import type { AgentRun, Plan } from '@arbio-station/contracts';
import { type LlmAttempt, type LlmGateway, LlmGatewayError } from '../llm/index.js';
import { type BudgetDimension, BudgetExhaustedError, type BudgetTracker } from './budget.js';
import { rulesContextOf } from './interpret.js';
import { type InterpretationLike, interpretTurnRules } from './interpretation.js';
import {
  type GuardReport,
  guardPlan,
  type PlannerOutput,
  PlannerOutputSchema,
} from './plan-guard.js';
import type { ToolInputValidator } from './ports.js';
import { buildPlanMessages, PROMPT_TEMPLATES } from './prompts.js';
import { planWithRules, RULES_PLANNER_ID } from './rules-planner.js';
import { looksLikeInjection, sanitizeText } from './sanitize.js';
import type { ContextSnapshot } from './snapshot.js';

export type TriggerKind = AgentRun['trigger']['kind'];

export interface PlanTrigger {
  readonly kind: TriggerKind;
  readonly ref: string | null;
  /** The raw guest/staff turn that caused the run, if any. */
  readonly turn?: {
    readonly turnId: string | null;
    readonly text: string;
    readonly language: string | null;
    /** When the client observed the turn (fingerprint time); defaults to run start. */
    readonly observedAt?: string;
  } | null;
  readonly instruction?: string | null;
  /** Interpretation of the turn, when the caller already ran interpretTurn. */
  readonly interpretation?: InterpretationLike | null;
}

export interface PlanResult {
  readonly plan: Plan;
  readonly plannerId: string;
  readonly degraded: boolean;
  readonly degradedReason: string | null;
  readonly model: AgentRun['model'];
  readonly promptTemplateId: string | null;
  readonly report: GuardReport;
  readonly attempts: readonly LlmAttempt[];
  readonly budgetExhausted: BudgetDimension | null;
}

export interface CentralPlanner {
  plan(
    snapshot: ContextSnapshot,
    trigger: PlanTrigger,
    budget: BudgetTracker,
    opts?: { readonly signal?: AbortSignal },
  ): Promise<PlanResult>;
}

export interface PlannerDeps {
  readonly gateway: LlmGateway;
  readonly validator?: ToolInputValidator;
  readonly confidenceThreshold?: number;
}

const budgetPlan = (dimension: BudgetDimension): PlannerOutput => ({
  problemUpdate: null,
  evidenceNeeded: [],
  proposedActions: [],
  followups: [],
  confidence: 0,
  humanReason: 'budget_exhausted',
  humanReasonDetail: `The agent run stopped: its ${dimension.replace('_', ' ')} budget is used up.`,
  guestReply: null,
  claims: [],
});

/**
 * THE central planner (A-001, A-002, A-003). Voice turns, web chat, staff instructions,
 * copilot "propose" requests, timers and detectors all end here. LLM primary with typed JSON
 * output; on any provider failure or unusable output, rules@1 runs and the result is visibly
 * `degraded`. Every output (LLM or rules) passes `guardPlan`. It proposes only.
 */
export const createCentralPlanner = (deps: PlannerDeps): CentralPlanner => ({
  async plan(snapshot, trigger, budget, opts = {}) {
    const interpretation =
      trigger.interpretation ??
      (trigger.turn
        ? interpretTurnRules(
            sanitizeText(trigger.turn.text).text,
            rulesContextOf(snapshot, trigger.turn.language),
          )
        : null);
    const guard = (raw: PlannerOutput) =>
      guardPlan(raw, snapshot, {
        ...(deps.validator ? { validator: deps.validator } : {}),
        ...(deps.confidenceThreshold !== undefined
          ? { confidenceThreshold: deps.confidenceThreshold }
          : {}),
        safetyRisk: interpretation?.problems.some((p) => p.safetyRisk) ?? false,
        extraCitable: trigger.turn?.turnId ? [trigger.turn.turnId] : [],
        triggerFlagged: trigger.turn ? looksLikeInjection(trigger.turn.text) : false,
      });
    const rules = (reason: string, attempts: readonly LlmAttempt[]): PlanResult => {
      const { plan, report } = guard(
        planWithRules({
          snapshot,
          interpretation,
          triggerTurnId: trigger.turn?.turnId ?? null,
          triggerKind: trigger.kind,
          reason,
        }),
      );
      return {
        plan,
        plannerId: RULES_PLANNER_ID,
        degraded: true,
        degradedReason: reason,
        model: null,
        promptTemplateId: null,
        report,
        attempts,
        budgetExhausted: null,
      };
    };
    const exhausted = (dimension: BudgetDimension, attempts: readonly LlmAttempt[]): PlanResult => {
      const { plan, report } = guard(budgetPlan(dimension));
      return {
        plan,
        plannerId: RULES_PLANNER_ID,
        degraded: false,
        degradedReason: null,
        model: null,
        promptTemplateId: null,
        report,
        attempts,
        budgetExhausted: dimension,
      };
    };

    try {
      budget.check();
    } catch (e) {
      if (e instanceof BudgetExhaustedError) return exhausted(e.dimension, []);
      throw e;
    }
    if (!deps.gateway.status.available) {
      return rules(`llm_unavailable: ${deps.gateway.status.reason ?? 'unconfigured'}`, []);
    }
    try {
      const result = await deps.gateway.generate({
        task: 'plan',
        schema: PlannerOutputSchema,
        schemaName: 'Plan',
        messages: buildPlanMessages(snapshot, {
          turn: trigger.turn ?? null,
          instruction: trigger.instruction ?? null,
          triggerKind: trigger.kind,
        }),
        ...(opts.signal ? { signal: opts.signal } : {}),
        beforeAttempt: () => budget.beforeModelCall(),
        afterAttempt: (a) => budget.recordModelCall(a),
      });
      const { plan, report } = guard(result.value);
      return {
        plan,
        plannerId: `llm:${result.provider}/${result.model}`,
        degraded: false,
        degradedReason: null,
        model: { provider: result.provider, model: result.model, version: result.modelVersion },
        promptTemplateId: result.promptTemplateId,
        report,
        attempts: result.attempts,
        budgetExhausted: null,
      };
    } catch (e) {
      if (e instanceof BudgetExhaustedError) return exhausted(e.dimension, []);
      if (e instanceof LlmGatewayError) {
        if (e.code === 'aborted') throw e;
        const reason =
          e.lastErrorCode === 'invalid_output'
            ? 'invalid_model_output: the model output did not match the Plan schema'
            : `provider_outage: ${e.lastErrorCode ?? e.code}`;
        return rules(reason, e.attempts);
      }
      throw e;
    }
  },
});

export { PROMPT_TEMPLATES };
