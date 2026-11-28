import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `verification` module (x-module: verification in docs/api/openapi.yaml).
 * Owner: W3 operations (resolution verifiers). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const verificationRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.post('/cases/:caseId/confirm-fix', op('confirmFix'), notImplemented);
  r.get('/cases/:caseId/resolutions', op('listCaseResolutions'), notImplemented);
  r.get('/resolutions/:resolutionId', op('getResolution'), notImplemented);
  return r;
};
