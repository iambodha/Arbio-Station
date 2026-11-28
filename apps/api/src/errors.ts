import { type ErrorType, errorTitle, type ProblemDetails } from '@arbio-station/contracts';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError, z } from 'zod';
import type { Logger } from './logging/logger.js';

/** Every error the API returns has this shape. No stack traces, no input values. */
export const API_ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'MFA_REQUIRED',
  'MFA_SETUP_REQUIRED',
  'NOT_STAFF',
  'FORBIDDEN',
  'FORBIDDEN_RESERVATION',
  'POLICY_DENIED',
  'GUEST_TOKEN_INVALID',
  'GUEST_TOKEN_EXPIRED',
  'WEBHOOK_SIGNATURE_MISSING',
  'WEBHOOK_SIGNATURE_INVALID',
  'WEBHOOK_TIMESTAMP_INVALID',
  'WEBHOOK_TIMESTAMP_STALE',
  'WEBHOOK_REPLAY',
  'ORIGIN_NOT_ALLOWED',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'CONFLICT',
  'UNPROCESSABLE',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;
export const ApiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    /** Only for VALIDATION_FAILED: where the input is wrong (paths, never values). */
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ApiErrorCode,
    message: string,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const errorBody = (
  code: string,
  message: string,
  issues?: ApiErrorBody['error']['issues'],
): ApiErrorBody => ({ error: issues ? { code, message, issues } : { code, message } });

export const errorResponse = (c: Context, error: ApiError): Response => {
  for (const [k, v] of Object.entries(error.headers)) c.header(k, v);
  return c.json(errorBody(error.code, error.message), error.status);
};

const STATUS_CODES: Partial<Record<number, ApiErrorCode>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

// ---------------------------------------------------------------------------------------------
// /v1 answers RFC 9457 application/problem+json (ADR 0005); legacy routes keep { error }.
// ---------------------------------------------------------------------------------------------

export const isV1Path = (path: string): boolean => path === '/v1' || path.startsWith('/v1/');

/** Legacy ApiErrorCode → the stable v1 problem `type` (so existing guards work under /v1). */
export const PROBLEM_TYPE_OF: Readonly<Record<ApiErrorCode, ErrorType>> = {
  BAD_REQUEST: 'bad_request',
  VALIDATION_FAILED: 'validation_failed',
  UNAUTHENTICATED: 'unauthenticated',
  MFA_REQUIRED: 'mfa_required',
  MFA_SETUP_REQUIRED: 'mfa_setup_required',
  NOT_STAFF: 'not_staff',
  FORBIDDEN: 'forbidden',
  FORBIDDEN_RESERVATION: 'forbidden',
  POLICY_DENIED: 'policy_denied',
  GUEST_TOKEN_INVALID: 'guest_token_invalid',
  GUEST_TOKEN_EXPIRED: 'guest_token_expired',
  WEBHOOK_SIGNATURE_MISSING: 'signature_missing',
  WEBHOOK_SIGNATURE_INVALID: 'signature_invalid',
  WEBHOOK_TIMESTAMP_INVALID: 'signature_timestamp_invalid',
  WEBHOOK_TIMESTAMP_STALE: 'signature_timestamp_stale',
  WEBHOOK_REPLAY: 'signature_replayed',
  ORIGIN_NOT_ALLOWED: 'origin_not_allowed',
  NOT_FOUND: 'not_found',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  CONFLICT: 'conflict',
  UNPROCESSABLE: 'unprocessable',
  PAYLOAD_TOO_LARGE: 'payload_too_large',
  RATE_LIMITED: 'rate_limited',
  INTERNAL_ERROR: 'internal_error',
};

export interface ProblemOptions {
  readonly status: ContentfulStatusCode;
  readonly detail?: string;
  readonly errors?: ProblemDetails['errors'];
  readonly operationId?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** An RFC 9457 response. Never includes input values, stack traces or secrets. */
export const problemResponse = (c: Context, type: ErrorType, options: ProblemOptions): Response => {
  const body: ProblemDetails = {
    type,
    title: errorTitle(type),
    status: options.status,
    ...(options.detail ? { detail: options.detail } : {}),
    instance: c.req.path,
    requestId: (c.get('requestId') as string | undefined) ?? 'unknown',
    ...(options.errors ? { errors: options.errors } : {}),
    ...(options.operationId ? { operationId: options.operationId } : {}),
  };
  return c.body(JSON.stringify(body), options.status, {
    ...options.headers,
    'Content-Type': 'application/problem+json',
  });
};

/**
 * Hono onError handler: typed JSON errors, never a stack trace or exception message from an
 * unknown error (it could contain data). Unknown errors are logged (redacted) and become 500.
 * Under /v1 the same errors are rendered as problem+json.
 */
export const createErrorHandler =
  (logger: Logger) =>
  (error: Error, c: Context): Response => {
    const v1 = isV1Path(c.req.path);
    if (error instanceof ApiError) {
      if (!v1) return errorResponse(c, error);
      return problemResponse(c, PROBLEM_TYPE_OF[error.code], {
        status: error.status,
        detail: error.message,
        headers: error.headers,
      });
    }
    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      }));
      if (v1) {
        return problemResponse(c, 'validation_failed', {
          status: 400,
          detail: 'Request validation failed',
          errors: issues,
        });
      }
      return c.json(errorBody('VALIDATION_FAILED', 'Request validation failed', issues), 400);
    }
    if (error instanceof HTTPException && error.status < 500) {
      const code = STATUS_CODES[error.status] ?? 'BAD_REQUEST';
      if (v1) return problemResponse(c, PROBLEM_TYPE_OF[code], { status: error.status });
      return c.json(errorBody(code, error.message || code), error.status);
    }
    logger.error('unhandled error', {
      method: c.req.method,
      path: c.req.path,
      errorName: error.name,
      errorMessage: error.message,
    });
    if (v1) return problemResponse(c, 'internal_error', { status: 500 });
    return c.json(errorBody('INTERNAL_ERROR', 'Internal server error'), 500);
  };

export const notFoundHandler = (c: Context): Response =>
  isV1Path(c.req.path)
    ? problemResponse(c, 'not_found', { status: 404 })
    : c.json(errorBody('NOT_FOUND', 'Not found'), 404);
