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
    handle((req, res) =>
      toolPage(
        req,
        runtime.adapters(runtime.context(res).tenantId).statuses(),
        (a) => a.adapterId,
        runtime.context(res).tenantId,
      ),
    ),
  );
  r.get(
    '/integrations/:adapterId',
    op('getIntegration'),
    handle((req, res) => {
      const s = runtime
        .adapters(runtime.context(res).tenantId)
        .statuses()
        .find((a) => a.adapterId === paramOf(req, 'adapterId'));
      if (!s) throw new ProblemError('not_found', 404, 'Adapter not found');
      return s;
    }),
  );
  return r;
};
