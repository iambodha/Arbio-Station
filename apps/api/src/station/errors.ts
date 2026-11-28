import type { CaseEvent, DomainError } from '@arbio-station/tickets';
import { ApiError } from '../errors.js';

const NOT_FOUND = new Set([
  'CASE_NOT_FOUND',
  'UNKNOWN_RESERVATION',
  'UNKNOWN_UNIT',
  'UNKNOWN_TICKET',
  'UNKNOWN_SUBTICKET',
  'UNKNOWN_PROPOSAL',
  'UNKNOWN_CARD',
  'UNKNOWN_SUGGESTION',
  'UNKNOWN_ACTION',
  'UNKNOWN_CONSENT',
  'UNKNOWN_JOB',
]);

/**
 * A DomainError as a typed API error. Messages name ids and rules, never input values
 * (the core builds them from ids and Zod paths).
 */
export const apiErrorOf = (e: DomainError): ApiError => {
  if (e.code === 'VALIDATION_FAILED') return new ApiError(400, 'VALIDATION_FAILED', e.message);
  if (NOT_FOUND.has(e.code)) return new ApiError(404, 'NOT_FOUND', `${e.code}: ${e.message}`);
  if (e.code === 'CONCURRENCY_CONFLICT') return new ApiError(409, 'CONFLICT', e.message);
  if (e.code === 'FORBIDDEN') return new ApiError(403, 'FORBIDDEN', e.message);
  return new ApiError(422, 'UNPROCESSABLE', `${e.code}: ${e.message}`);
};

/** The policy denials among produced events (the core records them instead of failing). */
export const denialsOf = (
  events: readonly CaseEvent[],
): readonly { readonly rule: string; readonly reason: string }[] =>
  events.flatMap((e) =>
    e.type === 'PolicyEvaluated' && !e.payload.allowed
      ? [{ rule: e.payload.rule, reason: e.payload.reason }]
      : [],
  );

/** Throws 403 POLICY_DENIED when the command was refused by policy. */
export const assertAllowed = (events: readonly CaseEvent[]): void => {
  const [denial] = denialsOf(events);
  if (denial) throw new ApiError(403, 'POLICY_DENIED', `${denial.rule}: ${denial.reason}`);
};
