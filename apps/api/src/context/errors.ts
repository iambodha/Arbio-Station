import type { ErrorType } from '@arbio-station/contracts';

/**
 * Error of the context / history services. `type` is a contract ERROR_TYPES code, so the HTTP
 * layer (being ported to Express) maps it to problem+json without knowing these modules.
 * Messages never contain input values.
 */
export class EvidenceServiceError extends Error {
  constructor(
    readonly type: Extract<
      ErrorType,
      | 'not_found'
      | 'forbidden'
      | 'insufficient_scope'
      | 'cursor_invalid'
      | 'validation_failed'
      | 'conflict'
    >,
    message: string,
  ) {
    super(message);
    this.name = 'EvidenceServiceError';
  }
}
