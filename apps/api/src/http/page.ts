import { DEFAULT_PAGE_LIMIT, PageQuerySchema, type pageOf } from '@arbio-station/contracts';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { parseQuery } from './validate.js';

export interface PageRequest {
  readonly cursor: string | undefined;
  readonly limit: number;
}

/** A list-envelope schema: `pageOf(item)` or an operation's `XPageSchema` (contracts). */
export type PageSchema = ReturnType<typeof pageOf<z.ZodType>>;

/** `?cursor=&limit=` of a list operation (limit 1-200, default 50; ADR 0005). */
export const pageQueryOf = (req: Request): PageRequest => {
  const q = parseQuery(req, PageQuerySchema.loose());
  return { cursor: q.cursor, limit: q.limit ?? DEFAULT_PAGE_LIMIT };
};

/**
 * Sends a list envelope. Its shape is the contract's alone (`pageOf()` in
 * @arbio-station/contracts): the page is parsed by the operation's page schema (unknown fields
 * stripped, a malformed page is a 500) and sent as parsed. Nothing here names envelope fields,
 * so an envelope change in contracts needs no edit in this file.
 */
export const sendPage = <S extends PageSchema>(
  res: Response,
  schema: S,
  page: z.input<S>,
  status = 200,
): void => {
  const parsed = schema.safeParse(page);
  // Not a ZodError: that would be answered as a client 400. Paths only, never values.
  if (!parsed.success) {
    const paths = parsed.error.issues
      .map((i) => i.path.map(String).join('.') || '(root)')
      .join(', ');
    throw new Error(`list page does not match its contract schema at ${paths}`);
  }
  res.status(status).json(parsed.data);
};
