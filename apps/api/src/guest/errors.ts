import type { ErrorType } from '@arbio-station/contracts';

/**
 * A guest-module failure with its contract error type (RFC 9457 `type`). Framework-agnostic: the
 * HTTP layer renders it as problem+json. `detail` is guest-safe text (no ids of other guests, no
 * codes, no internal reasoning).
 */
export class GuestError extends Error {
  constructor(
    readonly type: ErrorType,
    readonly status: number,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'GuestError';
  }
}

export const notFound = (what = 'Not found') => new GuestError('not_found', 404, what);
