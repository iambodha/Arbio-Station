/**
 * Typed domain errors: a command that cannot be applied at all (unknown ids, invalid
 * transitions, bad input). Policy denials are NOT errors: they are recorded as events
 * (PolicyEvaluated with allowed=false) so the audit log shows who tried what.
 */
export const DOMAIN_ERROR_CODES = [
  'CASE_NOT_FOUND',
  'CASE_ALREADY_EXISTS',
  'CASE_IS_TERMINAL',
  'INVALID_TRANSITION',
  'CLOSE_GUARD_FAILED',
  'UNKNOWN_RESERVATION',
  'UNKNOWN_UNIT',
  'FACT_MISMATCH',
  'UNKNOWN_TICKET',
  'UNKNOWN_SUBTICKET',
  'SUBTICKET_NOT_OPEN',
  'NO_PENDING_HANDOVER',
  'HANDOVER_ALREADY_PENDING',
  'PARENT_HAS_OPEN_CHILDREN',
  'UNKNOWN_PROPOSAL',
  'UNKNOWN_CARD',
  'INVALID_DECISION',
  'UNKNOWN_SUGGESTION',
  'NOT_IMPLEMENTED',
  'UNKNOWN_ACTION',
  'ACTION_NOT_PENDING',
  'ACTION_NOT_APPROVED',
  'AMOUNT_REQUIRED',
  'UNKNOWN_CONSENT',
  'CONSENT_NOT_NEEDED',
  'CONSENT_NOT_PENDING',
  'RESERVATION_NOT_IN_CASE',
  'MERGE_NOT_ALLOWED',
  'NOT_AN_INCIDENT',
  'GUEST_CONFIRMATION_REQUIRED',
  'NOTHING_TO_REOPEN',
  'VALIDATION_FAILED',
  'FORBIDDEN',
  'UNKNOWN_JOB',
  'CONCURRENCY_CONFLICT',
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export interface DomainError {
  readonly kind: 'DomainError';
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export const domainError = (
  code: DomainErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): DomainError =>
  details
    ? { kind: 'DomainError', code, message, details }
    : { kind: 'DomainError', code, message };

export const isDomainError = (value: unknown): value is DomainError =>
  typeof value === 'object' &&
  value !== null &&
  (value as { kind?: unknown }).kind === 'DomainError';
