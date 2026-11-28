import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `jobs` module (x-module: jobs in docs/api/openapi.yaml).
 * Owner: W3 operations (durable jobs, follow-ups). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const jobsRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/cases/:caseId/followups', op('listCaseFollowups'), notImplemented);
  r.post('/cases/:caseId/followups', op('scheduleFollowup'), notImplemented);
  r.post('/cases/:caseId/followups/:followupId/cancel', op('cancelFollowup'), notImplemented);
  return r;
};
