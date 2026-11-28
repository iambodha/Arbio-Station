import type { Request } from 'express';
import { ZodError, type z } from 'zod';
import { jsonBodyOf } from './body.js';
import { queryOf } from './request.js';

/**
 * Parses one part of a request with a contract (zod) schema. Failures become 400
 * validation_failed (problem+json under /v1) listing `body.x` / `query.x` / `params.x` paths,
 * never the values (errors.ts renders ZodError).
 */
const parseAt = <S extends z.ZodType>(where: string, schema: S, value: unknown): z.infer<S> => {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ZodError(result.error.issues.map((i) => ({ ...i, path: [where, ...i.path] })));
};

/** The JSON body (an empty body counts as `{}`; invalid JSON → 400 bad_request). */
export const parseBody = <S extends z.ZodType>(req: Request, schema: S): z.infer<S> =>
  parseAt('body', schema, jsonBodyOf(req));

/** The query string (first value per key). */
export const parseQuery = <S extends z.ZodType>(req: Request, schema: S): z.infer<S> =>
  parseAt('query', schema, queryOf(req));

/** The route parameters (e.g. `{ caseId: CaseIdSchema }`). */
export const parseParams = <S extends z.ZodType>(req: Request, schema: S): z.infer<S> =>
  parseAt('params', schema, { ...req.params });
