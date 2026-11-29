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
  readonly detail: string;
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly provider: LlmProviderId | null = null,
    readonly usage: LlmUsage | null = null,
    readonly status: number | null = null,
  ) {
    const clean = redactString(message).slice(0, 500);
    super(clean);
    this.detail = clean;
  }
}

const httpStatus = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599 ? v : null;

const statusOf = (e: unknown): number | null => {
  if (typeof e !== 'object' || e === null) return null;
  const r = e as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    error?: { code?: unknown; status?: unknown };
  };
  return (
    httpStatus(r.status) ??
    httpStatus(r.statusCode) ??
    httpStatus(r.code) ??
    httpStatus(r.error?.code)
  );
};

const upstreamDetailOf = (e: unknown): string => {
  if (typeof e === 'string') return e;
  if (typeof e !== 'object' || e === null) return String(e);
  const r = e as {
    message?: unknown;
    body?: unknown;
    details?: unknown;
    error?: { message?: unknown; status?: unknown; details?: unknown };
    cause?: unknown;
  };
  const parts: string[] = [];
  if (typeof r.message === 'string' && r.message.trim()) parts.push(r.message.trim());
  const nestedMsg = typeof r.error?.message === 'string' ? r.error.message.trim() : '';
  if (nestedMsg && !parts.some((p) => p.includes(nestedMsg))) parts.push(nestedMsg);
  const nestedStatus = typeof r.error?.status === 'string' ? r.error.status.trim() : '';
  if (nestedStatus && !parts.some((p) => p.includes(nestedStatus))) parts.push(nestedStatus);
  if (parts.length === 0 && typeof r.body === 'string' && r.body.trim()) parts.push(r.body.trim());
  if (parts.length === 0 && r.cause instanceof Error && r.cause.message.trim()) {
    parts.push(r.cause.message.trim());
  }
  if (parts.length > 0) return parts.join(' — ');
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
};

/** Maps an SDK / network error onto an LlmError (provider-neutral, preserving upstream detail). */
export const classifyError = (e: unknown, provider: LlmProviderId): LlmError => {
  if (e instanceof LlmError) return e;
  const status = statusOf(e);
  const message = upstreamDetailOf(e);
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
  const prefix = status !== null ? `${provider} (HTTP ${status})` : provider;
  return new LlmError(code, `${prefix}: ${message}`, provider, null, status);
};
