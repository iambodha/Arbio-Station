import { z } from 'zod';
import { component } from './registry.js';

/**
 * RFC 9457 problem details. Every /v1 error is `application/problem+json` with a stable
 * snake_case `type` code (a relative URI reference) from ERROR_TYPES. Clients branch on `type`,
 * never on `title`/`detail` text. Adding a code is additive; renaming one is breaking.
 * (Named ProblemDetails to keep "Problem" for the domain problem instance, A-015.)
 */
export const ERROR_TYPES = {
  bad_request: 400,
  validation_failed: 400,
  cursor_invalid: 400,
  idempotency_key_required: 400,
  unauthenticated: 401,
  guest_token_invalid: 401,
  guest_token_expired: 401,
  signature_missing: 401,
  signature_invalid: 401,
  signature_timestamp_invalid: 401,
  signature_timestamp_stale: 401,
  signature_replayed: 401,
  mfa_required: 403,
  mfa_setup_required: 403,
  not_staff: 403,
  forbidden: 403,
  insufficient_scope: 403,
  origin_not_allowed: 403,
  policy_denied: 403,
  identity_not_verified: 403,
  not_found: 404,
  demo_mode_disabled: 404,
  method_not_allowed: 405,
  conflict: 409,
  invalid_transition: 409,
  idempotency_in_progress: 409,
  turn_revision_conflict: 409,
  conversation_closed: 409,
  approval_not_pending: 409,
  version_conflict: 412,
  payload_too_large: 413,
  unsupported_media_type: 415,
  idempotency_key_reused: 422,
  unprocessable: 422,
  identity_challenge_failed: 422,
  rate_limited: 429,
  internal_error: 500,
  not_implemented: 501,
  adapter_unavailable: 503,
  service_unavailable: 503,
} as const satisfies Record<string, number>;

export type ErrorType = keyof typeof ERROR_TYPES;

export const ErrorTypeSchema = component(
  'ErrorType',
  z.enum(Object.keys(ERROR_TYPES) as [ErrorType, ...ErrorType[]]),
  'Stable machine-readable error code (RFC 9457 "type", a relative URI reference).',
);

export const FieldErrorSchema = component(
  'FieldError',
  z.object({
    path: z.string().describe('Where the input is wrong, e.g. body.text.original.'),
    message: z.string(),
  }),
  'One validation error. Never echoes the input value.',
);

export const ProblemDetailsSchema = component(
  'ProblemDetails',
  z.object({
    type: ErrorTypeSchema,
    title: z.string().describe('Short human summary of the type (stable per type).'),
    status: z.number().int().min(400).max(599),
    detail: z.string().optional().describe('Human explanation for this occurrence. No secrets.'),
    instance: z.string().optional().describe('Request path of this occurrence.'),
    requestId: z.string().describe('X-Request-Id of the request (support/log correlation).'),
    errors: z.array(FieldErrorSchema).optional(),
    retryAfterSeconds: z.number().int().min(0).optional(),
    operationId: z
      .string()
      .optional()
      .describe('The operation that answered (always set on not_implemented).'),
  }),
  'RFC 9457 problem details (application/problem+json).',
);
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

/** Default HTTP status of an error type. */
export const errorStatus = (type: ErrorType): number => ERROR_TYPES[type];

/** Title per type: the snake_case code in words ("not_implemented" → "Not implemented"). */
export const errorTitle = (type: ErrorType): string => {
  const words = type.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
