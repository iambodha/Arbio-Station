import type { AgentRun, Plan } from '@arbio-station/contracts';
import { type LlmAttempt, type LlmGateway, LlmGatewayError } from '../llm/index.js';
import { abortCause, throwIfAborted } from './abort.js';
import { type BudgetDimension, BudgetExhaustedError, type BudgetTracker } from './budget.js';
import { rulesContextOf } from './interpret.js';
import { type InterpretationLike, interpretTurnRules } from './interpretation.js';
import {
  type GuardedPlan,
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
  /**
   * THE proposal-validation path: `guardPlan` with this planner's configured ToolInputValidator
   * and confidence policy. `plan()` uses it for LLM and rules output; the case copilot uses it
   * for its proposals, so every proposal source is validated identically (A-001, SEC-010).
   */
  guard(snapshot: ContextSnapshot, raw: PlannerOutput, context?: GuardContext): GuardedPlan;
}

export interface GuardContext {
  /** The trigger being planned on (its turn is citable; an injected turn blocks side effects). */
  readonly trigger?: PlanTrigger | null;
  /** The turn interpretation found a safety risk. */
  readonly safetyRisk?: boolean;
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
export const createCentralPlanner = (deps: PlannerDeps): CentralPlanner => {
  const guardWith: CentralPlanner['guard'] = (snapshot, raw, context = {}) => {
    const turn = context.trigger?.turn ?? null;
    return guardPlan(raw, snapshot, {
      ...(deps.validator ? { validator: deps.validator } : {}),
      ...(deps.confidenceThreshold !== undefined
        ? { confidenceThreshold: deps.confidenceThreshold }
        : {}),
      safetyRisk: context.safetyRisk ?? false,
      extraCitable: turn?.turnId ? [turn.turnId] : [],
      triggerFlagged: turn ? looksLikeInjection(turn.text) : false,
    });
  };

  const plan: CentralPlanner['plan'] = async (snapshot, trigger, budget, opts = {}) => {
    const interpretation =
      trigger.interpretation ??
      (trigger.turn
        ? interpretTurnRules(
            sanitizeText(trigger.turn.text).text,
            rulesContextOf(snapshot, trigger.turn.language),
          )
        : null);
    const guard = (raw: PlannerOutput) =>
      guardWith(snapshot, raw, {
        trigger,
        safetyRisk: interpretation?.problems.some((p) => p.safetyRisk) ?? false,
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
      throwIfAborted(opts.signal);
      budget.check();
    } catch (e) {
      const cause = abortCause(e, opts.signal);
      if (cause instanceof BudgetExhaustedError) return exhausted(cause.dimension, []);
      throw cause ?? e;
    }
    if (!deps.gateway.status.available) {
      return rules(`llm_unavailable: ${deps.gateway.status.reason ?? 'unconfigured'}`, []);
    }
    /** Every attempt, as it happens: kept for the trace even when the budget stops the call. */
    const attempts: LlmAttempt[] = [];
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
        remainingMs: () => budget.remainingMs(),
        beforeAttempt: () => budget.beforeModelCall(),
        afterAttempt: (a) => {
          attempts.push(a);
          budget.recordModelCall(a);
        },
      });
      // A result that arrived after the deadline or pushed spend over the limit is not
      // accepted, however good it looks (A-026).
      throwIfAborted(opts.signal);
      budget.check();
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
      const cause = abortCause(e, opts.signal);
      if (cause instanceof BudgetExhaustedError) return exhausted(cause.dimension, attempts);
      if (cause) throw cause;
      if (e instanceof LlmGatewayError) {
        if (e.code === 'aborted') throw e;
        const over = budget.exceeded();
        if (over) return exhausted(over, e.attempts);
        const reason =
          e.lastErrorCode === 'invalid_output'
            ? 'invalid_model_output: the model output did not match the Plan schema'
            : `provider_outage: ${e.lastErrorCode ?? e.code}`;
        return rules(reason, e.attempts);
      }
      throw e;
    }
  };

  return { plan, guard: guardWith };
};

export { PROMPT_TEMPLATES };
