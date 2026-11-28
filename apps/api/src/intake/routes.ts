import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `intake` module (x-module: intake in docs/api/openapi.yaml).
 * Owner: W3 operations (intake & integrations). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const intakeRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.post('/intake/external-events', op('ingestExternalEvent'), notImplemented);
  r.post('/intake/device-events', op('ingestDeviceEvent'), notImplemented);
  r.post('/intake/pms-events', op('ingestPmsEvent'), notImplemented);
  r.post('/intake/messages', op('ingestInboundMessage'), notImplemented);
  r.post('/intake/provider-callbacks', op('ingestProviderCallback'), notImplemented);
  return r;
};
