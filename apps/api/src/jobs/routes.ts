import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `jobs` module (x-module: jobs in docs/api/openapi.yaml).
 * Owner: W3 operations (durable jobs, follow-ups). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const jobsRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.get('/cases/:caseId/followups', op('listCaseFollowups'), notImplemented);
  r.post('/cases/:caseId/followups', op('scheduleFollowup'), notImplemented);
  r.post('/cases/:caseId/followups/:followupId/cancel', op('cancelFollowup'), notImplemented);
  return r;
};
