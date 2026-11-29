import type { ErrorType } from '@arbio-station/contracts';

/**
 * Everything that can go wrong on a guest call. Server errors carry the RFC 9457 `type`; the rest
 * are client-side: no answer (`network`, `timeout`), an answer that is not the contract
 * (`invalid_response`, `unexpected_status`), or no token in this tab (`no_token`).
 */
export type GuestErrorType =
  | ErrorType
  | 'backup_code_window_closed'
  | 'network'
  | 'timeout'
  | 'invalid_response'
  | 'unexpected_status'
  | 'http_error'
  | 'no_token'
  | 'invalid_request';

export class GuestApiError extends Error {
  readonly status: number;
  readonly type: GuestErrorType;
  readonly operationId: string;
  readonly detail: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(init: { status: number; type: GuestErrorType; operationId: string; detail?: string | undefined; retryAfterSeconds?: number | undefined }) {
    // Never put tokens, codes or response bodies in the message: it may end up in a console.
    super(`${init.operationId}: ${init.type} (${init.status})`);
    this.name = 'GuestApiError';
    this.status = init.status;
    this.type = init.type;
    this.operationId = init.operationId;
    this.detail = init.detail;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

const api = (e: unknown): GuestApiError | null => (e instanceof GuestApiError ? e : null);

/** 404: the exact resource is not (or no longer) visible to this guest. Never substitute another. */
export const isNotFound = (e: unknown): boolean => api(e)?.status === 404;
/** 501 not_implemented: the endpoint exists in the contract but is not built yet. */
export const isNotImplemented = (e: unknown): boolean => {
  const a = api(e);
  return a !== null && (a.status === 501 || a.type === 'not_implemented');
};
/** 403 policy_denied: a person has to approve this first, or stay window / policy gate refused it. */
export const isPolicyDenied = (e: unknown): boolean => api(e)?.type === 'policy_denied';
/** 403 of any subtype. */
export const isForbidden = (e: unknown): boolean => api(e)?.status === 403;
/** 429 rate_limited: too many attempts in a short window. */
export const isRateLimited = (e: unknown): boolean => {
  const a = api(e);
  return a !== null && (a.status === 429 || a.type === 'rate_limited');
};
/** 409 invalid_transition: the resource moved on; refetch and tell the guest. */
export const isInvalidTransition = (e: unknown): boolean => api(e)?.type === 'invalid_transition';
/**
 * The outcome is unknown: the server may or may not have stored the command (no answer, timeout,
 * 5xx except 501, or the same key still running). Retry with the SAME Idempotency-Key and tell the
 * guest it is pending, never that it was submitted.
 */
export const isOutcomeUnknown = (e: unknown): boolean => {
  const a = api(e);
  if (!a) return false;
  if (a.type === 'network' || a.type === 'timeout' || a.type === 'idempotency_in_progress') return true;
  return a.status >= 500 && a.status !== 501;
};
