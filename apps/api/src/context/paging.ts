import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, type Page } from '@arbio-station/contracts';
import { EvidenceServiceError } from './errors.js';

/** Offset cursors of the context / history services (opaque to clients: `o<base36>`). */
const encodeCursor = (offset: number) => `o${offset.toString(36)}`;
const decodeCursor = (cursor: string | null | undefined): number => {
  if (!cursor) return 0;
  const m = /^o([0-9a-z]{1,8})$/.exec(cursor);
  if (!m?.[1]) throw new EvidenceServiceError('cursor_invalid', 'invalid cursor');
  return Number.parseInt(m[1], 36);
};

export const pageWindow = (o: { readonly cursor?: string | null; readonly limit?: number }) => ({
  offset: decodeCursor(o.cursor),
  limit: Math.min(Math.max(1, o.limit ?? DEFAULT_PAGE_LIMIT), MAX_PAGE_LIMIT),
});

/** The contract envelope `{ data, meta }` of one offset window; `more` = a further row exists. */
export const offsetPage = <T>(
  data: readonly T[],
  window: { readonly offset: number; readonly limit: number },
  more: boolean,
): Page<T> => {
  const nextCursor = more ? encodeCursor(window.offset + window.limit) : null;
  return { data, meta: { nextCursor, limit: window.limit, hasMore: nextCursor !== null } };
};
