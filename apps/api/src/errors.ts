import { type ErrorType, errorTitle, type ProblemDetails } from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { ZodError, z } from 'zod';
import { requestPath } from './http/request.js';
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

/** An HTTP status that carries a body (no 1xx / 204 / 304). */
export type ContentfulStatusCode = number;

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

export const errorResponse = (res: Response, error: ApiError): void => {
  for (const [k, v] of Object.entries(error.headers)) res.setHeader(k, v);
  res.status(error.status).json(errorBody(error.code, error.message));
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

/**
 * A v1 error raised by /v1 code with its contract `type` directly (problem+json under /v1;
 * legacy paths never see it, but render it as { error } with the upper-cased type).
 */
export class ProblemError extends Error {
  constructor(
    readonly type: ErrorType,
    readonly status: ContentfulStatusCode,
    readonly detail?: string,
    readonly extra: Omit<ProblemOptions, 'status' | 'detail'> = {},
  ) {
    super(detail ?? type);
    this.name = 'ProblemError';
  }
}

export interface ProblemOptions {
  readonly status: ContentfulStatusCode;
  readonly detail?: string;
  readonly errors?: ProblemDetails['errors'];
  readonly operationId?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** An RFC 9457 response. Never includes input values, stack traces or secrets. */
export const problemResponse = (
  req: Request,
  res: Response,
  type: ErrorType,
  options: ProblemOptions,
): void => {
  const operationId = options.operationId ?? res.locals.operation?.operationId;
  const body: ProblemDetails = {
    type,
    title: errorTitle(type),
    status: options.status,
    ...(options.detail ? { detail: options.detail } : {}),
    instance: requestPath(req),
    requestId: res.locals.requestId ?? 'unknown',
    ...(options.errors ? { errors: options.errors } : {}),
    ...(operationId ? { operationId } : {}),
  };
  for (const [k, v] of Object.entries(options.headers ?? {})) res.setHeader(k, v);
  res.status(options.status).type('application/problem+json').send(JSON.stringify(body));
};

/** Express errors (e.g. from express itself) carry an HTTP status. */
const httpStatusOf = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  const value = typeof status === 'number' ? status : statusCode;
  return typeof value === 'number' && value >= 400 && value < 600 ? value : undefined;
};

/**
 * Express error handler (registered last): typed JSON errors, never a stack trace or exception
 * message from an unknown error (it could contain data). Unknown errors are logged (redacted)
 * and become 500. Under /v1 the same errors are rendered as problem+json.
 */
export const createErrorHandler =
  (logger: Logger): ErrorRequestHandler =>
  (error: unknown, req, res, _next) => {
    // A streaming response (SSE) already started: nothing to render; log (redacted) and end it
    // (Express' default handler would print the stack to stderr).
    if (res.headersSent) {
      logger.error('error after response started', {
        method: req.method,
        path: requestPath(req),
        errorName: error instanceof Error ? error.name : 'unknown',
      });
      if (!res.writableEnded) res.end();
      return;
    }
    const v1 = isV1Path(requestPath(req));
    if (error instanceof OperationsError && v1) {
      const status =
        error.code === 'not_found'
          ? 404
          : error.code === 'forbidden'
            ? 403
            : error.code === 'precondition_failed'
              ? 412
              : error.code === 'invalid_transition'
                ? 409
                : 400;
      return problemResponse(
        req,
        res,
        error.code === 'precondition_failed' ? 'version_conflict' : error.code,
        { status, detail: error.message },
      );
    }
    if (error instanceof ApiError) {
      if (!v1) return errorResponse(res, error);
      return problemResponse(req, res, PROBLEM_TYPE_OF[error.code], {
        status: error.status,
        detail: error.message,
        headers: error.headers,
      });
    }
    if (error instanceof ProblemError) {
      if (v1) {
        return problemResponse(req, res, error.type, {
          ...error.extra,
          status: error.status,
          ...(error.detail ? { detail: error.detail } : {}),
        });
      }
      for (const [k, v] of Object.entries(error.extra.headers ?? {})) res.setHeader(k, v);
      res
        .status(error.status)
        .json(errorBody(error.type.toUpperCase(), error.detail ?? errorTitle(error.type)));
      return;
    }
    if (error instanceof ZodError) {
      const issues = error.issues.map((i) => ({
        path: i.path.map(String).join('.'),
        message: i.message,
      }));
      if (v1) {
        return problemResponse(req, res, 'validation_failed', {
          status: 400,
          detail: 'Request validation failed',
          errors: issues,
        });
      }
      res.status(400).json(errorBody('VALIDATION_FAILED', 'Request validation failed', issues));
      return;
    }
    const status = httpStatusOf(error);
    if (status !== undefined && status < 500) {
      const code = STATUS_CODES[status] ?? 'BAD_REQUEST';
      if (v1) return problemResponse(req, res, PROBLEM_TYPE_OF[code], { status });
      res.status(status).json(errorBody(code, code));
      return;
    }
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('unhandled error', {
      method: req.method,
      path: requestPath(req),
      errorName: err.name,
      errorMessage: err.message,
    });
    if (v1) return problemResponse(req, res, 'internal_error', { status: 500 });
    res.status(500).json(errorBody('INTERNAL_ERROR', 'Internal server error'));
  };

/** Registered after every route: a typed 404 (problem+json under /v1). */
export const notFoundHandler: RequestHandler = (req, res) => {
  if (isV1Path(requestPath(req))) return problemResponse(req, res, 'not_found', { status: 404 });
  res.status(404).json(errorBody('NOT_FOUND', 'Not found'));
};
