import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `history` module (x-module: history in docs/api/openapi.yaml).
 * Owner: W1 evidence (history/memory search, feedback storage). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const historyRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/history/resolutions', op('searchHistoricalResolutions'), notImplemented);
  r.get('/history/conversations', op('searchHistoricalConversations'), notImplemented);
  r.post('/feedback', op('createFeedback'), notImplemented);
  r.get('/feedback', op('listFeedback'), notImplemented);
  return r;
};
