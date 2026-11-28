import { Hono } from 'hono';
import { agentRoutes } from '../agent/routes.js';
import type { AppDeps } from '../app.js';
import { casesRoutes } from '../cases/routes.js';
import { contextRoutes } from '../context/routes.js';
import { conversationsRoutes } from '../conversations/routes.js';
import { correlationRoutes } from '../correlation/routes.js';
import { guestRoutes } from '../guest/routes.js';
import { historyRoutes } from '../history/routes.js';
import { intakeRoutes } from '../intake/routes.js';
import { integrationsRoutes } from '../integrations/routes.js';
import { jobsRoutes } from '../jobs/routes.js';
import { platformRoutes } from '../platform/routes.js';
import { policyRoutes } from '../policy/routes.js';
import { toolsRoutes } from '../tools/routes.js';
import { verificationRoutes } from '../verification/routes.js';
import type { V1Env } from './kit.js';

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
 */
export const createV1Router = (deps: AppDeps): Hono<V1Env> => {
  const v1 = new Hono<V1Env>();
  for (const routes of V1_MODULE_ROUTERS) v1.route('/', routes(deps));
  return v1;
};
