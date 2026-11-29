import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { ProblemError } from '../errors.js';
import { handle, paramOf } from '../http/index.js';
import { executionOf } from '../jobs/runtime.js';
import { toolPage } from '../tools/page.js';
import { op, v1Router } from '../v1/kit.js';

export const integrationsRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const runtime = executionOf(deps);
  r.get(
    '/integrations',
    op('listIntegrations'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      return toolPage(
        req,
        runtime.adapters(ctx.tenantId).statuses(),
        (a) => a.adapterId,
        ctx.tenantId,
      );
    }),
  );
  r.get(
    '/integrations/:adapterId',
    op('getIntegration'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const s = runtime
        .adapters(ctx.tenantId)
        .statuses()
        .find((a) => a.adapterId === paramOf(req, 'adapterId'));
      if (!s) throw new ProblemError('not_found', 404, 'Adapter not found');
      return s;
    }),
  );
  return r;
};
