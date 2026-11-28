import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `tools` module (x-module: tools in docs/api/openapi.yaml).
 * Owner: W3 operations (tool registry, action lifecycle). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const toolsRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/tools', op('listTools'), notImplemented);
  r.get('/tools/:toolId', op('getTool'), notImplemented);
  r.get('/actions', op('listActions'), notImplemented);
  r.post('/actions', op('proposeAction'), notImplemented);
  r.get('/actions/:actionId', op('getAction'), notImplemented);
  r.post('/actions/:actionId/assert-execution', op('assertActionExecution'), notImplemented);
  r.post('/actions/:actionId/retry', op('retryAction'), notImplemented);
  r.post('/actions/:actionId/reconcile', op('reconcileAction'), notImplemented);
  r.post('/actions/:actionId/cancel', op('cancelAction'), notImplemented);
  return r;
};
