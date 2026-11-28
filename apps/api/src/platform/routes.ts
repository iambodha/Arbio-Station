import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `platform` module (x-module: platform in docs/api/openapi.yaml).
 * Owner: Integration/platform agent (auth changes need a security review; audit reads delegate to W1). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const platformRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/system/health', op('getHealth'), notImplemented);
  r.get('/system/readiness', op('getReadiness'), notImplemented);
  r.get('/system/runtime', op('getRuntime'), notImplemented);
  r.get('/system/openapi', op('getOpenApiDocument'), notImplemented);
  r.post('/auth/sign-in/email', op('signInEmail'), notImplemented);
  r.post('/auth/two-factor/verify-totp', op('verifyTotp'), notImplemented);
  r.post('/auth/two-factor/enable', op('enableTwoFactor'), notImplemented);
  r.post('/auth/two-factor/get-totp-uri', op('getTotpUri'), notImplemented);
  r.get('/auth/get-session', op('getAuthSession'), notImplemented);
  r.post('/auth/sign-out', op('signOut'), notImplemented);
  r.post('/guest-links', op('issueGuestLink'), notImplemented);
  r.get('/me', op('getMe'), notImplemented);
  r.get('/audit/chain', op('verifyAuditChain'), notImplemented);
  r.get('/audit/events', op('listAuditEvents'), notImplemented);
  r.get('/audit/people/:staffId', op('listAuditEventsByStaff'), notImplemented);
  r.get('/demo/state', op('getDemoState'), notImplemented);
  r.post('/demo/reset', op('resetDemo'), notImplemented);
  r.post('/demo/advance', op('advanceDemo'), notImplemented);
  return r;
};
