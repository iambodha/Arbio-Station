import type { AgentRun, Money } from '@arbio-station/contracts';
import { type LlmAttempt, moneyOfMicros } from '../llm/index.js';

/** Planner budget (A-026): a run can never loop or spend indefinitely. */
export type RunBudget = AgentRun['budget'];

export const DEFAULT_BUDGET: RunBudget = {
  maxModelCalls: 4,
  maxToolCalls: 12,
  maxCost: { amountMinor: 50, currency: 'USD' },
  wallClockMs: 90_000,
};

export type BudgetDimension = 'model_calls' | 'tool_calls' | 'cost' | 'wall_clock';

export class BudgetExhaustedError extends Error {
  override readonly name = 'BudgetExhaustedError';
  constructor(readonly dimension: BudgetDimension) {
    super(`run budget exhausted: ${dimension}`);
  }
}

export interface BudgetUsage {
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** micro-USD; null once any unpriced model was used. */
  readonly costMicros: number | null;
}

export interface BudgetTracker {
  readonly limits: RunBudget;
  /** Throws BudgetExhaustedError if another model call is not allowed. */
  beforeModelCall(): void;
  recordModelCall(attempt: LlmAttempt): void;
  /** Throws if another tool/context lookup is not allowed. */
  beforeToolCall(): void;
  recordToolCall(): void;
  /**
   * The run is over budget: past its wall-clock deadline, or spend above the cost limit. Checked
   * after every awaited call, success included: an over-budget result is never accepted.
   */
  exceeded(): BudgetDimension | null;
  /** Throws BudgetExhaustedError when `exceeded()`. */
  check(): void;
  /** Wall-clock time left (ms; ≤ 0 once the deadline passed). Provider timeouts are clamped to it. */
  remainingMs(): number;
  readonly exhausted: BudgetDimension | null;
  usage(): BudgetUsage;
  usageForRun(): AgentRun['usage'];
}

const costLimitMicros = (m: Money | null): number | null =>
  m && m.currency === 'USD' ? m.amountMinor * 10_000 : null;

export const createBudgetTracker = (
  limits: RunBudget = DEFAULT_BUDGET,
  now: () => number = Date.now,
): BudgetTracker => {
  const started = now();
  let modelCalls = 0;
  let toolCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costMicros: number | null = 0;
  let exhausted: BudgetDimension | null = null;
  const maxCost = costLimitMicros(limits.maxCost);
  const stop = (d: BudgetDimension): never => {
    exhausted ??= d;
    throw new BudgetExhaustedError(d);
  };
  const tracker: BudgetTracker = {
    limits,
    exceeded() {
      if (now() - started > limits.wallClockMs) return 'wall_clock';
      if (maxCost !== null && costMicros !== null && costMicros > maxCost) return 'cost';
      return null;
    },
    check() {
      const d = tracker.exceeded();
      if (d) stop(d);
    },
    remainingMs: () => limits.wallClockMs - (now() - started),
    beforeModelCall() {
      tracker.check();
      // No room left for another priced call once spend reached the limit.
      if (maxCost !== null && costMicros !== null && costMicros >= maxCost) stop('cost');
      if (modelCalls >= limits.maxModelCalls) stop('model_calls');
    },
    recordModelCall(a) {
      modelCalls++;
      inputTokens += a.usage.inputTokens;
      outputTokens += a.usage.outputTokens;
      costMicros = costMicros === null || a.costMicros === null ? null : costMicros + a.costMicros;
    },
    beforeToolCall() {
      tracker.check();
      if (toolCalls >= limits.maxToolCalls) stop('tool_calls');
    },
    recordToolCall() {
      toolCalls++;
    },
    get exhausted() {
      return exhausted;
    },
    usage: () => ({ modelCalls, toolCalls, inputTokens, outputTokens, costMicros }),
    usageForRun: () => ({
      modelCalls,
      toolCalls,
      inputTokens,
      outputTokens,
      cost: costMicros === null ? null : moneyOfMicros(costMicros),
    }),
  };
  return tracker;
};
