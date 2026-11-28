import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `integrations` module (x-module: integrations in docs/api/openapi.yaml).
 * Owner: W3 operations (adapters & registry). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const integrationsRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/integrations', op('listIntegrations'), notImplemented);
  r.get('/integrations/:adapterId', op('getIntegration'), notImplemented);
  return r;
};
