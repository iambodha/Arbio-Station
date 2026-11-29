import { MeSchema, type RuntimeMode } from '@arbio-station/contracts';
import { eq } from 'drizzle-orm';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { type AuthRoutePath, betterAuthHandler } from '../auth/routes.js';
import { actorOfPrincipal, policyScopesFor } from '../composition/context.js';
import { tenants } from '../db/evidence-schema.js';
import { createClientIpResolver } from '../security/client-ip.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `platform` module (x-module: platform in docs/api/openapi.yaml).
 * Owner: Integration/platform agent (auth changes need a security review; audit reads delegate to W1). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 *
 * /v1/auth/* is Better Auth (the same six allowlisted endpoints as legacy /auth/*, the same
 * session cookies); errors are problem+json. Every other /v1/auth path is the /v1 404.
 */
export const platformRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const clientIp = deps.clientIp ?? createClientIpResolver(deps.env.trustProxy);
  const auth = (path: AuthRoutePath) => betterAuthHandler(deps.auth, clientIp, path, 'v1');
  r.get('/system/health', op('getHealth'), notImplemented);
  r.get('/system/readiness', op('getReadiness'), notImplemented);
  r.get('/system/runtime', op('getRuntime'), notImplemented);
  r.get('/system/openapi', op('getOpenApiDocument'), notImplemented);
  r.post('/auth/sign-in/email', op('signInEmail'), auth('/sign-in/email'));
  r.post('/auth/two-factor/verify-totp', op('verifyTotp'), auth('/two-factor/verify-totp'));
  r.post('/auth/two-factor/enable', op('enableTwoFactor'), auth('/two-factor/enable'));
  r.post('/auth/two-factor/get-totp-uri', op('getTotpUri'), auth('/two-factor/get-totp-uri'));
  r.get('/auth/get-session', op('getAuthSession'), auth('/get-session'));
  r.post('/auth/sign-out', op('signOut'), auth('/sign-out'));
  r.post('/guest-links', op('issueGuestLink'), notImplemented);
  // Same actor as legacy GET /me (staff session cookie, MFA enforced by authenticate/op());
  // adds tenant, granted scopes and runtime mode.
  r.get('/me', op('getMe'), async (_req, res) => {
    const principal = res.locals.principal;
    const actor = principal && actorOfPrincipal(principal);
    if (principal?.kind !== 'staff' || !actor) throw new Error('getMe: staff principal expected');
    const [row] = await deps.db
      .select({ name: tenants.name, mode: tenants.runtimeMode })
      .from(tenants)
      .where(eq(tenants.id, principal.tenantId));
    const scopes = await (deps.authorization?.scopesFor ?? policyScopesFor)(principal);
    res.json(
      MeSchema.parse({
        actor,
        tenant: { id: principal.tenantId, name: row?.name ?? principal.tenantId },
        scopes: [...scopes],
        runtime: { mode: (row?.mode ?? 'simulation') as RuntimeMode, demo: deps.env.demoMode },
      }),
    );
  });
  r.get('/audit/chain', op('verifyAuditChain'), notImplemented);
  r.get('/audit/events', op('listAuditEvents'), notImplemented);
  r.get('/audit/people/:staffId', op('listAuditEventsByStaff'), notImplemented);
  r.get('/demo/state', op('getDemoState'), notImplemented);
  r.post('/demo/reset', op('resetDemo'), notImplemented);
  r.post('/demo/advance', op('advanceDemo'), notImplemented);
  return r;
};
