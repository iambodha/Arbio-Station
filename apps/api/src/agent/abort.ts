import { LlmGatewayError } from '../llm/index.js';
import { BudgetExhaustedError } from './budget.js';

/**
 * Run abort plumbing (A-026, O-002). A run's AbortSignal fires for exactly two reasons: a caller
 * cancelled it (`RunCancelledError`) or its wall-clock deadline passed (`BudgetExhaustedError`
 * 'wall_clock'). Every await in a run either takes the signal (LLM gateway, ports) or is raced
 * against it, and every step that would commit something (proposals, completion) checks it.
 */
export class RunCancelledError extends Error {
  override readonly name = 'RunCancelledError';
  constructor() {
    super('run cancelled');
  }
}

export type AbortCause = RunCancelledError | BudgetExhaustedError;

/** Why `signal` fired: the run deadline, or (for any other reason) a cancellation. */
export const abortReason = (signal: AbortSignal): AbortCause =>
  signal.reason instanceof BudgetExhaustedError || signal.reason instanceof RunCancelledError
    ? signal.reason
    : new RunCancelledError();

/** Throws the abort cause (cancellation or deadline) if `signal` fired. */
export const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw abortReason(signal);
};

/** Throws only for a cancellation; deadline expiry is handled at the budget checkpoints. */
export const throwIfCancelled = (signal?: AbortSignal): void => {
  if (!signal?.aborted) return;
  const reason = abortReason(signal);
  if (reason instanceof RunCancelledError) throw reason;
};

/**
 * After a failed await: the run's abort cause, if the failure is (or coincides with) one. An LLM
 * call that ran into the run deadline (`deadline`) counts as wall-clock exhaustion.
 */
export const abortCause = (e: unknown, signal?: AbortSignal): AbortCause | null => {
  if (signal?.aborted) return abortReason(signal);
  if (e instanceof LlmGatewayError && e.code === 'deadline') {
    return new BudgetExhaustedError('wall_clock');
  }
  return e instanceof RunCancelledError || e instanceof BudgetExhaustedError ? e : null;
};

/** Settles like `work`, but rejects with the abort cause as soon as `signal` fires. */
export const raceAbort = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
};
