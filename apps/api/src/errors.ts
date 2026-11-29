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
  'TOKEN_REVOKED',
  'GUEST_CONFIRMATION_REQUIRED',
  'INVALID_TRANSITION',
  'UNSUPPORTED_MEDIA_TYPE',
  'UPSTREAM_UNAVAILABLE',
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
    /** Machine-readable details (paths or blocker codes, never input values). */
    readonly issues?: ApiErrorBody['error']['issues'],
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
  return c.json(errorBody(error.code, error.message, error.issues), error.status);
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

/**
 * Hono onError handler: typed JSON errors, never a stack trace or exception message from an
 * unknown error (it could contain data). Unknown errors are logged (redacted) and become 500.
 */
export const createErrorHandler =
  (logger: Logger) =>
  (error: Error, c: Context): Response => {
    if (error instanceof ApiError) return errorResponse(c, error);
    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      }));
      return c.json(errorBody('VALIDATION_FAILED', 'Request validation failed', issues), 400);
    }
    if (error instanceof HTTPException && error.status < 500) {
      const code = STATUS_CODES[error.status] ?? 'BAD_REQUEST';
      return c.json(errorBody(code, error.message || code), error.status);
    }
    logger.error('unhandled error', {
      method: c.req.method,
      path: c.req.path,
      errorName: error.name,
      errorMessage: error.message,
    });
    return c.json(errorBody('INTERNAL_ERROR', 'Internal server error'), 500);
  };

export const notFoundHandler = (c: Context): Response =>
  c.json(errorBody('NOT_FOUND', 'Not found'), 404);
