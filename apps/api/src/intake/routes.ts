import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `intake` module (x-module: intake in docs/api/openapi.yaml).
 * Owner: W3 operations (intake & integrations). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const intakeRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.post('/intake/external-events', op('ingestExternalEvent'), notImplemented);
  r.post('/intake/device-events', op('ingestDeviceEvent'), notImplemented);
  r.post('/intake/pms-events', op('ingestPmsEvent'), notImplemented);
  r.post('/intake/messages', op('ingestInboundMessage'), notImplemented);
  r.post('/intake/provider-callbacks', op('ingestProviderCallback'), notImplemented);
  return r;
};
