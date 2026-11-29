import type { z } from 'zod';
import { LlmError, type LlmErrorCode, RETRYABLE } from './errors.js';
import { costMicrosOf, type ProviderModels, TASK_POLICY, type TaskPolicy } from './policy.js';
import type {
  LlmMessage,
  LlmProvider,
  LlmProviderId,
  LlmTask,
  LlmUsage,
  StructuredResult,
} from './types.js';

export interface GatewayProvider {
  readonly provider: LlmProvider;
  readonly models: ProviderModels;
}

export interface LlmGatewayStatus {
  readonly available: boolean;
  readonly primary: LlmProviderId | null;
  readonly fallback: LlmProviderId | null;
  /** Why the gateway is unavailable / degraded (shown to staff; never contains secrets). */
  readonly reason: string | null;
}

/** One provider attempt (O-002 trace detail, O-005 cost). */
export interface LlmAttempt {
  readonly provider: LlmProviderId;
  readonly model: string;
  readonly ok: boolean;
  readonly errorCode: LlmErrorCode | null;
  readonly errorDetail?: string | null;
  readonly latencyMs: number;
  readonly usage: LlmUsage;
  readonly costMicros: number | null;
  readonly fallback: boolean;
}

export interface GenerateCall<T> {
  readonly task: LlmTask;
  readonly schema: z.ZodType<T>;
  readonly schemaName: string;
  readonly messages: readonly LlmMessage[];
  readonly signal?: AbortSignal;
  /** Time left in the caller's deadline (ms); each attempt's timeout is clamped to it (A-026). */
  readonly remainingMs?: () => number;
  /** Called before every provider attempt; throw to stop (e.g. the run budget, A-026). */
  readonly beforeAttempt?: (info: { provider: LlmProviderId; model: string }) => void;
  /** Called after every attempt (success or failure) for usage accounting. */
  readonly afterAttempt?: (attempt: LlmAttempt) => void;
}

export interface GatewayResult<T> extends StructuredResult<T> {
  readonly costMicros: number | null;
  readonly attempts: readonly LlmAttempt[];
  readonly fallbackUsed: boolean;
  readonly promptTemplateId: string;
}

export class LlmGatewayError extends Error {
  override readonly name = 'LlmGatewayError';
  constructor(
    /** `deadline`: an attempt ran into the caller's deadline (`remainingMs`); no retry. */
    readonly code: 'unconfigured' | 'exhausted' | 'aborted' | 'deadline',
    message: string,
    readonly attempts: readonly LlmAttempt[],
    readonly lastErrorCode: LlmErrorCode | null,
    readonly lastErrorDetail: string | null = null,
  ) {
    super(message);
  }
}

export interface LlmGateway {
  readonly status: LlmGatewayStatus;
  readonly policy: Readonly<Record<LlmTask, TaskPolicy>>;
  /** Model the gateway would use first for a task ("provider/model"), or null if unavailable. */
  modelFor(task: LlmTask): { provider: LlmProviderId; model: string } | null;
  generate<T>(call: GenerateCall<T>): Promise<GatewayResult<T>>;
}

export interface GatewayOptions {
  readonly primary: GatewayProvider | null;
  readonly fallback?: GatewayProvider | null;
  readonly policy?: Readonly<Record<LlmTask, TaskPolicy>>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly backoffMs?: number;
  /** Reason shown when no provider is configured. */
  readonly unavailableReason?: string;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ZERO: LlmUsage = { inputTokens: 0, outputTokens: 0 };

/**
 * The LLM gateway: per-task model policy, bounded retries with backoff on the primary, then
 * the fallback provider, with token/cost accounting per attempt. It never decides what to do
 * with a failure: callers (the planner) fall back to rules and mark the run degraded (A-003).
 */
export const createLlmGateway = (opts: GatewayOptions): LlmGateway => {
  const policy = opts.policy ?? TASK_POLICY;
  const sleep = opts.sleep ?? realSleep;
  const backoff = opts.backoffMs ?? 250;
  const chain = [opts.primary, opts.fallback ?? null].filter(
    (p): p is GatewayProvider => p !== null,
  );
  const status: LlmGatewayStatus = {
    available: chain.length > 0,
    primary: chain[0]?.provider.id ?? null,
    fallback: chain[1]?.provider.id ?? null,
    reason: chain.length > 0 ? null : (opts.unavailableReason ?? 'no LLM provider is configured'),
  };

  return {
    status,
    policy,
    modelFor: (task) => {
      const first = chain[0];
      return first ? { provider: first.provider.id, model: first.models[policy[task].tier] } : null;
    },
    async generate<T>(call: GenerateCall<T>): Promise<GatewayResult<T>> {
      const p = policy[call.task];
      const attempts: LlmAttempt[] = [];
      if (chain.length === 0) {
        throw new LlmGatewayError('unconfigured', status.reason ?? 'unconfigured', attempts, null);
      }
      let lastCode: LlmErrorCode | null = null;
      let lastDetail: string | null = null;
      for (const [index, entry] of chain.entries()) {
        const model = entry.models[p.tier];
        for (let attempt = 0; attempt <= p.retries; attempt++) {
          if (call.signal?.aborted) {
            throw new LlmGatewayError(
              'aborted',
              'aborted by caller',
              attempts,
              lastCode,
              lastDetail,
            );
          }
          call.beforeAttempt?.({ provider: entry.provider.id, model });
          const remaining = call.remainingMs?.();
          const timeoutMs =
            remaining === undefined
              ? p.timeoutMs
              : Math.max(1, Math.min(p.timeoutMs, Math.floor(remaining)));
          const clamped = timeoutMs < p.timeoutMs;
          const started = Date.now();
          try {
            const result = await entry.provider.generateStructured(call.schema, call.messages, {
              model,
              schemaName: call.schemaName,
              timeoutMs,
              temperature: p.temperature,
              maxOutputTokens: p.maxOutputTokens,
              ...(call.signal ? { signal: call.signal } : {}),
            });
            const ok: LlmAttempt = {
              provider: entry.provider.id,
              model,
              ok: true,
              errorCode: null,
              errorDetail: null,
              latencyMs: result.latencyMs,
              usage: result.usage,
              costMicros: costMicrosOf(model, result.usage),
              fallback: index > 0,
            };
            attempts.push(ok);
            call.afterAttempt?.(ok);
            const priced = attempts.map((a) => a.costMicros);
            return {
              ...result,
              costMicros: priced.includes(null)
                ? null
                : priced.reduce<number>((s, c) => s + (c ?? 0), 0),
              attempts,
              fallbackUsed: index > 0,
              promptTemplateId: p.promptTemplateId,
            };
          } catch (e) {
            if (!(e instanceof LlmError)) throw e;
            lastCode = e.code;
            lastDetail = e.detail;
            const usage = e.usage ?? ZERO;
            const failed: LlmAttempt = {
              provider: entry.provider.id,
              model,
              ok: false,
              errorCode: e.code,
              errorDetail: e.detail,
              latencyMs: Math.max(0, Date.now() - started),
              usage,
              costMicros: costMicrosOf(model, usage),
              fallback: index > 0,
            };
            attempts.push(failed);
            call.afterAttempt?.(failed);
            if (e.code === 'aborted') {
              throw new LlmGatewayError(
                'aborted',
                'aborted by caller',
                attempts,
                lastCode,
                lastDetail,
              );
            }
            if (e.code === 'timeout' && clamped) {
              throw new LlmGatewayError(
                'deadline',
                "the caller's deadline expired during the call",
                attempts,
                lastCode,
                lastDetail,
              );
            }
            if (!RETRYABLE.has(e.code)) break;
            if (attempt < p.retries) await sleep(backoff * 2 ** attempt);
          }
        }
      }
      throw new LlmGatewayError(
        'exhausted',
        `all LLM providers failed (last: ${lastCode ?? 'unknown'}${lastDetail ? ` — ${lastDetail}` : ''})`,
        attempts,
        lastCode,
        lastDetail,
      );
    },
  };
};
