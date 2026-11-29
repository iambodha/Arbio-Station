/**
 * The voice server's only way to Arbio data (docs/product/ARCHITECTURE.md §4): guest-scoped reads
 * with the session's guest token, and HMAC-signed intake. No data pack, no staff-scope reads.
 * Guest tokens and the intake secret never reach a browser, the LLM, a transcript or a log.
 */
import {
  ApiClientError,
  createGuestClient,
  createIntakeClient,
  type FetchLike,
  type GuestClient,
  type IntakeClient,
} from '@arbio-station/api-client';

export interface ArbioApiConfig {
  readonly baseUrl: string;
  readonly intakeSecret: string;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  /** Guest reads answer a live conversation: keep them short (default 4 s). */
  readonly guestTimeoutMs?: number;
  /** Intake runs in the outbox, off the conversation path (default 8 s). */
  readonly intakeTimeoutMs?: number;
}

export interface ArbioApi {
  readonly baseUrl: string;
  guest(token: string): GuestClient;
  readonly intake: IntakeClient;
}

export function createArbioApi(config: ArbioApiConfig): ArbioApi {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  return {
    baseUrl,
    guest: token =>
      createGuestClient({
        baseUrl,
        token,
        timeoutMs: config.guestTimeoutMs ?? 4_000,
        ...(config.fetch ? { fetch: config.fetch } : {}),
      }),
    intake: createIntakeClient({
      baseUrl,
      secret: config.intakeSecret,
      timeoutMs: config.intakeTimeoutMs ?? 8_000,
      ...(config.fetch ? { fetch: config.fetch } : {}),
      ...(config.now ? { now: config.now } : {}),
    }),
  };
}

/** A refused guest token (unknown, expired or revoked link). Anything else is "API unavailable". */
export const isAuthRefusal = (error: unknown): boolean =>
  error instanceof ApiClientError && (error.status === 401 || error.status === 403);

/**
 * Whether an intake failure may succeed later: network, timeout, 5xx, 408, 429, and 401/403
 * (a secret being rotated; the item stays until the configuration is fixed). Validation and
 * conflict answers (400, 404, 409, 413, 422) never will.
 */
export function isRetryable(error: unknown): boolean {
  // The client validates with the core's strict schema before sending: a bad payload stays bad.
  if (error instanceof Error && error.name === 'ZodError') return false;
  if (!(error instanceof ApiClientError)) return true;
  if (error.status === 0) return true;
  if (error.status >= 500) return true;
  return [401, 403, 408, 425, 429].includes(error.status);
}

/** Short, secret-free description for logs and the outbox file (never the response body). */
export function describeError(error: unknown): string {
  if (error instanceof ApiClientError) return `${error.status || 'network'} ${error.code}`.slice(0, 120);
  if (error instanceof Error && error.name === 'ZodError') return 'invalid payload';
  return 'unexpected error';
}
