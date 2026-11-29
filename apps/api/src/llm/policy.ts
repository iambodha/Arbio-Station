import type { LlmProviderId, LlmTask } from './types.js';

/**
 * Per-task model policy (A-005). Domain code names a task, never a model. Models per provider
 * come from env (see config.ts); the rest is policy: timeouts, retries, determinism, size.
 */
export type ModelTier = 'reasoning' | 'fast';

export interface TaskPolicy {
  readonly tier: ModelTier;
  readonly timeoutMs: number;
  /** Extra attempts on the same provider for retryable errors (timeouts, 429/5xx, bad JSON). */
  readonly retries: number;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  /** Prompt template id recorded on runs (O-002). */
  readonly promptTemplateId: string;
}

export const TASK_POLICY: Readonly<Record<LlmTask, TaskPolicy>> = {
  plan: {
    tier: 'reasoning',
    timeoutMs: 30_000,
    retries: 1,
    temperature: 0.1,
    maxOutputTokens: 4096,
    promptTemplateId: 'plan@1',
  },
  interpret_turn: {
    tier: 'fast',
    timeoutMs: 12_000,
    retries: 1,
    temperature: 0,
    maxOutputTokens: 2048,
    promptTemplateId: 'interpret_turn@1',
  },
  copilot_answer: {
    tier: 'reasoning',
    timeoutMs: 30_000,
    retries: 1,
    temperature: 0.2,
    maxOutputTokens: 3072,
    promptTemplateId: 'copilot@1',
  },
};

export type ProviderModels = Readonly<Record<ModelTier, string>>;

/** Defaults when GEMINI_MODEL / OPENAI_MODEL (+ *_FAST_MODEL) are not set. */
export const DEFAULT_MODELS: Readonly<Record<Exclude<LlmProviderId, 'fake'>, ProviderModels>> = {
  gemini: { reasoning: 'gemini-2.5-pro', fast: 'gemini-2.5-flash' },
  openai: { reasoning: 'gpt-4.1', fast: 'gpt-4.1-mini' },
};

/**
 * List prices in USD per 1M tokens (input, output). ESTIMATES for cost accounting (O-005) and
 * the run cost budget (A-026); unknown models report cost = null. Keep in sync with provider
 * pricing pages when models change.
 */
export const PRICE_USD_PER_MTOK: Readonly<Record<string, readonly [number, number]>> = {
  'gemini-2.5-pro': [1.25, 10],
  'gemini-2.5-flash': [0.3, 2.5],
  'gpt-4.1': [2, 8],
  'gpt-4.1-mini': [0.4, 1.6],
  'fake-model': [1, 1],
};

/** Cost in micro-USD (USD per 1M tokens == micro-USD per token), or null if unpriced. */
export const costMicrosOf = (
  model: string,
  usage: { inputTokens: number; outputTokens: number },
): number | null => {
  const price = PRICE_USD_PER_MTOK[model];
  if (!price) return null;
  return Math.round(usage.inputTokens * price[0] + usage.outputTokens * price[1]);
};

/** micro-USD → contract Money (integer cents, rounded up so budgets are conservative). */
export const moneyOfMicros = (micros: number): { amountMinor: number; currency: 'USD' } => ({
  amountMinor: Math.ceil(micros / 10_000),
  currency: 'USD',
});
