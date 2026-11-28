import { DEFAULT_PAGE_LIMIT, type Page, PageQuerySchema } from '@arbio-station/contracts';
import type { Request, Response } from 'express';
import { parseQuery } from './validate.js';

export interface PageRequest {
  readonly cursor: string | undefined;
  readonly limit: number;
}

/** `?cursor=&limit=` of a list operation (limit 1-200, default 50; ADR 0005). */
export const pageQueryOf = (req: Request): PageRequest => {
  const q = parseQuery(req, PageQuerySchema.loose());
  return { cursor: q.cursor, limit: q.limit ?? DEFAULT_PAGE_LIMIT };
};

/** Sends the list envelope `{ data, nextCursor }` (nextCursor null on the last page). */
export const sendPage = <T>(res: Response, page: Page<T>, status = 200): void => {
  res.status(status).json({ data: page.data, nextCursor: page.nextCursor });
};
