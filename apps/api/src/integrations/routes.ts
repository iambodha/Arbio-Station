import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `integrations` module (x-module: integrations in docs/api/openapi.yaml).
 * Owner: W3 operations (adapters & registry). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const integrationsRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.get('/integrations', op('listIntegrations'), notImplemented);
  r.get('/integrations/:adapterId', op('getIntegration'), notImplemented);
  return r;
};
