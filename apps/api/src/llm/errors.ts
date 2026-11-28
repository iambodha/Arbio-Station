import { redactString } from '../logging/redact.js';
import type { LlmProviderId, LlmUsage } from './types.js';

export type LlmErrorCode =
  | 'unconfigured'
  | 'timeout'
  | 'aborted'
  | 'rate_limited'
  | 'unavailable'
  | 'auth'
  | 'bad_request'
  | 'invalid_output'
  | 'provider_error';

/** Codes worth another attempt (same provider, after backoff). */
export const RETRYABLE: ReadonlySet<LlmErrorCode> = new Set([
  'timeout',
  'rate_limited',
  'unavailable',
  'invalid_output',
  'provider_error',
]);

/**
 * A provider failure. The message goes through the shared redactor (provider keys, bearer
 * tokens, contact data, codes) and is bounded; it never carries keys or payloads.
 */
export class LlmError extends Error {
  override readonly name = 'LlmError';
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly provider: LlmProviderId | null = null,
    readonly usage: LlmUsage | null = null,
  ) {
    super(redactString(message).slice(0, 500));
  }
}

const statusOf = (e: unknown): number | null => {
  if (typeof e !== 'object' || e === null) return null;
  const s = (e as { status?: unknown; code?: unknown }).status;
  return typeof s === 'number' ? s : null;
};

/** Maps an SDK / network error onto an LlmError (provider-neutral). */
export const classifyError = (e: unknown, provider: LlmProviderId): LlmError => {
  if (e instanceof LlmError) return e;
  const status = statusOf(e);
  const message = e instanceof Error ? e.message : String(e);
  const code: LlmErrorCode =
    status === 401 || status === 403
      ? 'auth'
      : status === 429
        ? 'rate_limited'
        : status === 408 || (status !== null && status >= 500)
          ? 'unavailable'
          : status !== null && status >= 400
            ? 'bad_request'
            : /abort/i.test(message)
              ? 'aborted'
              : /timed? ?out|ETIMEDOUT/i.test(message)
                ? 'timeout'
                : /ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(message)
                  ? 'unavailable'
                  : 'provider_error';
  return new LlmError(code, `${provider}: ${message}`, provider);
};
