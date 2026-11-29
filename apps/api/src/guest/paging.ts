import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, type PageMeta } from '@arbio-station/contracts';
import { GuestError } from './errors.js';

export interface GuestPageQuery {
  readonly cursor?: string | null;
  readonly limit?: number;
}

export interface GuestPage<T> {
  readonly data: T[];
  readonly meta: PageMeta;
}

/**
 * Offset pages over a list that is already filtered to the guest's own reservation. The cursor
 * is bound to the list (`list`) and the reservation, so it cannot be replayed elsewhere.
 */
export const guestPage = <T>(
  items: readonly T[],
  query: GuestPageQuery,
  binding: { readonly list: string; readonly reservationId: string },
): GuestPage<T> => {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new GuestError('validation_failed', 400, `limit must be 1..${MAX_PAGE_LIMIT}`);
  }
  let offset = 0;
  if (query.cursor) {
    let raw: { l?: unknown; r?: unknown; o?: unknown } = {};
    try {
      const parsed: unknown = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    } catch {
      /* invalid below */
    }
    if (
      raw.l !== binding.list ||
      raw.r !== binding.reservationId ||
      typeof raw.o !== 'number' ||
      !Number.isSafeInteger(raw.o) ||
      raw.o < 0
    ) {
      throw new GuestError('cursor_invalid', 400, 'Invalid cursor');
    }
    offset = raw.o;
  }
  const data = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? offset + limit : null;
  return {
    data,
    meta: {
      nextCursor:
        next === null
          ? null
          : Buffer.from(
              JSON.stringify({ l: binding.list, r: binding.reservationId, o: next }),
            ).toString('base64url'),
      limit,
      hasMore: next !== null,
    },
  };
};
