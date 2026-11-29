import { Router } from 'express';
import { agentRoutes } from '../agent/routes.js';
import type { AppDeps } from '../app.js';
import { casesRoutes } from '../cases/routes.js';
import { policyScopesFor, tenantOfPrincipal } from '../composition/context.js';
import { DEFAULT_TENANT_ID } from '../composition/operations.js';
import { contextRoutes } from '../context/routes.js';
import { conversationsRoutes } from '../conversations/routes.js';
import { correlationRoutes } from '../correlation/routes.js';
import { guestRoutes } from '../guest/routes.js';
import { historyRoutes } from '../history/routes.js';
import { createIdempotency, createPostgresIdempotencyStore } from '../http/idempotency-store.js';
import { intakeRoutes } from '../intake/routes.js';
import { integrationsRoutes } from '../integrations/routes.js';
import { jobsRoutes } from '../jobs/routes.js';
import { platformRoutes } from '../platform/routes.js';
import { policyRoutes } from '../policy/routes.js';
import { toolsRoutes } from '../tools/routes.js';
import { verificationRoutes } from '../verification/routes.js';
import { createAuthorizer } from './authorize.js';

/** One router per module folder (S1 §9 + platform). Each owns its routes.ts; see ownership.md. */
export const V1_MODULE_ROUTERS = [
  platformRoutes,
  integrationsRoutes,
  intakeRoutes,
  conversationsRoutes,
  casesRoutes,
  correlationRoutes,
  contextRoutes,
  historyRoutes,
  agentRoutes,
  policyRoutes,
  toolsRoutes,
  jobsRoutes,
  verificationRoutes,
  guestRoutes,
] as const;

/**
 * The /v1 surface: exactly the operations of docs/api/openapi.yaml (test/v1-routes.test.ts).
 * Mounted by createApp at /v1 next to the legacy routes, which stay until clients migrate.
 * Installs the authorize(operation) hook every op() calls (v1/authorize.ts).
 */
export const createV1Router = (deps: AppDeps): Router => {
  const v1 = Router({ caseSensitive: true, strict: true });
  const authorizer = createAuthorizer({
    auth: deps.auth,
    guestTokens: deps.guestTokens,
    ...deps.authorization,
    // The policy engine's role → scope matrix (SEC-002); tests may override it.
    scopesFor: deps.authorization?.scopesFor ?? policyScopesFor,
  });
  const systemTenantId = deps.operations?.systemTenantId ?? DEFAULT_TENANT_ID;
  const idempotency = createIdempotency({
    store: createPostgresIdempotencyStore(deps.db),
    now: () => deps.clock.now(),
    tenantOf: (principal) =>
      principal.kind === 'anonymous'
        ? systemTenantId
        : tenantOfPrincipal(principal, systemTenantId),
  });
  v1.use((_req, res, next) => {
    res.locals.authorizer = authorizer;
    res.locals.idempotency = idempotency;
    next();
  });
  for (const routes of V1_MODULE_ROUTERS) v1.use(routes(deps));
  return v1;
};
