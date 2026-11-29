import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { ProblemError } from '../errors.js';
import { pageQueryOf } from '../http/page.js';

/** Seek pagination over authorized read models. A cursor belongs to one tenant/query. */
export const toolPage = <T>(
  req: Request,
  items: readonly T[],
  keyOf: (item: T) => string,
  scope: string,
) => {
  const { cursor, limit } = pageQueryOf(req);
  const query = Object.entries(req.query)
    .filter(([key]) => !['cursor', 'limit'].includes(key))
    .sort(([a], [b]) => a.localeCompare(b));
  const signature = createHash('sha256')
    .update(`${scope}:${req.path}:${JSON.stringify(query)}`)
    .digest('hex');
  let after = '';
  if (cursor) {
    try {
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
        signature?: string;
        after?: string;
      };
      if (
        value.signature !== signature ||
        typeof value.after !== 'string' ||
        value.after.length > 200
      )
        throw new Error('cursor_mismatch');
      after = value.after;
    } catch {
      throw new ProblemError('cursor_invalid', 400, 'Cursor does not match this list');
    }
  }
  const ordered = items
    .filter((item) => keyOf(item) > after)
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) === keyOf(b) ? 0 : 1));
  const data = ordered.slice(0, limit);
  const last = data.at(-1);
  return {
    data,
    nextCursor:
      ordered.length > limit && last
        ? Buffer.from(JSON.stringify({ signature, after: keyOf(last) })).toString('base64url')
        : null,
  };
};
