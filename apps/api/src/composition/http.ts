import { createHash } from 'node:crypto';
import {
  type Case,
  CaseIdSchema,
  DEFAULT_PAGE_LIMIT,
  type ErrorType,
  type GuestCase,
  operationById,
  PageQuerySchema,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import type { Request, RequestHandler, Response } from 'express';
import { ZodError, z } from 'zod';
import { AgentError } from '../agent/index.js';
import { EvidenceServiceError } from '../context/errors.js';
import { ProblemError } from '../errors.js';
import { headerOf, parseParams } from '../http/index.js';

/** Service errors (framework-agnostic) → problem+json types. Anything else passes through. */
export const problemOf = (error: unknown): unknown => {
  if (error instanceof OperationsError) {
    const [type, status]: [ErrorType, number] =
      error.code === 'forbidden'
        ? ['forbidden', 403]
        : error.code === 'not_found'
          ? ['not_found', 404]
          : error.code === 'invalid_transition'
            ? ['invalid_transition', 409]
            : error.code === 'precondition_failed'
              ? ['version_conflict', 412]
              : /cursor/i.test(error.message)
                ? ['cursor_invalid', 400]
                : ['unprocessable', 422];
    return new ProblemError(type, status, error.message);
  }
  if (error instanceof AgentError) {
    const [type, status]: [ErrorType, number] =
      error.code === 'FORBIDDEN'
        ? ['forbidden', 403]
        : error.code === 'NOT_FOUND'
          ? ['not_found', 404]
          : error.code === 'CONFLICT'
            ? ['invalid_transition', 409]
            : ['validation_failed', 400];
    return new ProblemError(type, status, error.message);
  }
  if (error instanceof EvidenceServiceError) {
    const status =
      error.type === 'not_found'
        ? 404
        : error.type === 'forbidden' || error.type === 'insufficient_scope'
          ? 403
          : error.type === 'conflict'
            ? 409
            : 400;
    return new ProblemError(error.type, status, error.message);
  }
  return error;
};

/**
 * A thin /v1 handler: `fn` parses, calls the service and returns the body (sent as JSON with
 * `status`), or writes the response itself (SSE, 204, pages) and returns undefined. Service
 * errors become problem+json via problemOf.
 */
export const route =
  <T>(fn: (req: Request, res: Response) => Promise<T>, status = 200): RequestHandler =>
  async (req, res, next) => {
    try {
      const value = await fn(req, res);
      if (res.headersSent || value === undefined) return;
      res.status(status).json(value);
    } catch (error) {
      next(problemOf(error));
    }
  };

/**
 * A response body checked against its contract schema (unknown fields stripped). A mismatch is
 * a server bug (500), never a client 400; only paths are reported, never values.
 */
export const contractOf = <S extends z.ZodType>(schema: S, value: z.input<S>): z.output<S> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((i) => i.path.map(String).join('.') || '(root)');
    throw new Error(`response does not match its contract schema at ${paths.join(', ')}`);
  }
  return parsed.data;
};

/** CaseService.execute returns the full Case to every non-guest actor (staff routes only). */
export const fullCase = (c: Case | GuestCase): Case => {
  if (!('version' in c)) throw new Error('guest projection on a staff route');
  return c;
};

/** The `{caseId}` path parameter (400 validation_failed when malformed). */
export const caseIdOf = (req: Request): string =>
  parseParams(req, z.object({ caseId: CaseIdSchema })).caseId;

/** `If-Match: "7"` (also `7`, `W/"7"`) → 7; undefined when absent (400 when malformed). */
export const ifMatchOf = (req: Request): number | undefined => {
  const raw = headerOf(req, 'if-match');
  if (raw === undefined) return undefined;
  const m = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(raw);
  if (!m) throw new ProblemError('bad_request', 400, 'If-Match must be the case version, e.g. "7"');
  return Number(m[1]);
};

/** ETag = case version (ADR 0005). */
export const setEtag = (res: Response, version: number): void => {
  res.setHeader('ETag', `"${version}"`);
};

/** A stale If-Match is 412 before any command runs (the service re-checks atomically). */
export const expectVersion = (ifMatch: number | undefined, current: number): number => {
  if (ifMatch !== undefined && ifMatch !== current) {
    throw new ProblemError('version_conflict', 412, 'Case version changed');
  }
  return current;
};

/**
 * Parses an operation's query (`?state=a&state=b` repeats array keys, ADR 0005) plus
 * `cursor`/`limit` of paged operations. Unknown keys are ignored; values are never echoed.
 */
export const parseOperationQuery = <T extends object = Record<never, never>>(
  req: Request,
  operationId: string,
): T & { cursor?: string; limit?: number } => {
  const full = (operationById(operationId).query ?? z.object({})).extend(PageQuerySchema.shape);
  const q = req.originalUrl.indexOf('?');
  const params = new URLSearchParams(q === -1 ? '' : req.originalUrl.slice(q + 1));
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(full.shape)) {
    if (!params.has(key)) continue;
    const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
    out[key] = inner instanceof z.ZodArray ? params.getAll(key) : params.get(key);
  }
  const parsed = full.safeParse(out);
  if (!parsed.success) {
    throw new ZodError(parsed.error.issues.map((i) => ({ ...i, path: ['query', ...i.path] })));
  }
  // The contract schema validated it; T only names the shape for the handler.
  return parsed.data as T & { cursor?: string; limit?: number };
};

const signatureOf = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16);

/**
 * One page of an in-memory list (offset cursor bound to the query `signature`, so a cursor
 * cannot be replayed against another filter). Lists that live in one case snapshot use this.
 */
export const pageOfArray = <T>(
  items: readonly T[],
  page: { readonly cursor?: string | undefined; readonly limit?: number | undefined },
  signature: unknown = null,
): { data: T[]; meta: { nextCursor: string | null; limit: number; hasMore: boolean } } => {
  const limit = page.limit ?? DEFAULT_PAGE_LIMIT;
  const sig = signatureOf(signature);
  let offset = 0;
  if (page.cursor) {
    const m = /^o(\d{1,9})s([A-Za-z0-9_-]{16})$/.exec(page.cursor);
    if (!m || m[2] !== sig) throw new ProblemError('cursor_invalid', 400, 'Invalid cursor');
    offset = Number(m[1]);
  }
  const data = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? `o${offset + limit}s${sig}` : null;
  return { data, meta: { nextCursor: next, limit, hasMore: next !== null } };
};
