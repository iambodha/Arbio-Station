import { AssertExecutionRequestSchema, ReasonRequestSchema } from '@arbio-station/contracts';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { ProblemError } from '../errors.js';
import { handle, paramOf, parseBody, requireIdempotencyKeyOf } from '../http/index.js';
import { enqueue } from '../jobs/queue.js';
import { executionOf } from '../jobs/runtime.js';
import { authorize } from '../policy/service.js';
import { op, v1Router } from '../v1/kit.js';
import { toolPage } from './page.js';
import { descriptorOf, toolOf, toolRegistry } from './registry.js';

export const toolsRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const runtime = executionOf(deps);
  r.get(
    '/tools',
    op('listTools'),
    handle(async (req, res) =>
      toolPage(
        req,
        [...toolRegistry.values()].map(descriptorOf),
        (t) => t.id,
        (await runtime.context(res)).tenantId,
      ),
    ),
  );
  r.get(
    '/tools/:toolId',
    op('getTool'),
    handle((req) => {
      const tool = toolOf(paramOf(req, 'toolId'));
      if (!tool) throw new ProblemError('not_found', 404, 'Tool not found');
      return descriptorOf(tool);
    }),
  );
  r.get(
    '/actions',
    op('listActions'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      return toolPage(
        req,
        (
          await runtime.tools.list(
            ctx,
            typeof req.query.caseId === 'string' ? req.query.caseId : undefined,
          )
        ).filter(
          (v) =>
            (!req.query.toolId || v.action.toolId === req.query.toolId) &&
            (!req.query.state || String(req.query.state).split(',').includes(v.action.state)),
        ),
        (v) => v.action.id,
        `${ctx.tenantId}:${ctx.actor.kind === 'staff' ? ctx.actor.staffId : ''}`,
      );
    }),
  );
  r.post(
    '/actions',
    op('proposeAction'),
    handle(
      async (req, res) =>
        runtime.tools.propose(await runtime.context(res), req.body, requireIdempotencyKeyOf(req)),
      201,
    ),
  );
  r.get(
    '/actions/:actionId',
    op('getAction'),
    handle(async (req, res) =>
      runtime.tools.detail(await runtime.context(res), paramOf(req, 'actionId')),
    ),
  );
  r.post(
    '/actions/:actionId/assert-execution',
    op('assertActionExecution'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      if (ctx.actor.kind !== 'staff') throw new ProblemError('forbidden', 403, 'Staff required');
      const { action, snapshot } = await runtime.tools.find(ctx, paramOf(req, 'actionId'));
      const body = parseBody(req, AssertExecutionRequestSchema);
      await runtime.cases.execute(
        ctx,
        action.caseId,
        {
          type: 'confirm_action',
          actionId: action.id,
          proof: {
            kind: 'human_assertion',
            assertion: {
              ...body,
              assertedBy: ctx.actor.staffId,
              assertedAt: runtime.now(),
              providerRef: body.providerRef ?? null,
              evidenceIds: body.evidenceIds ?? [],
              attachmentIds: body.attachmentIds ?? [],
            },
          },
        },
        { ifMatch: snapshot.case.version },
      );
      return (await runtime.tools.find(ctx, action.id)).action;
    }),
  );
  r.post(
    '/actions/:actionId/retry',
    op('retryAction'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const { action, snapshot } = await runtime.tools.find(ctx, paramOf(req, 'actionId'));
      const tool = toolOf(action.toolId);
      if (!tool) throw new ProblemError('not_found', 404, 'Tool not registered');
      if (
        action.state !== 'failed' ||
        tool.sideEffect === 'non_idempotent' ||
        tool.retryClass !== 'safe_retry'
      )
        throw new ProblemError('invalid_transition', 409, 'This action cannot be safely retried');
      const verdict = authorize(
        ctx,
        {
          tool,
          input: action.input,
          case: snapshot.case,
          facts: { regionTeam: snapshot.case.owner.team },
        },
        runtime.now(),
      );
      if (verdict.decision !== 'auto')
        throw new ProblemError('policy_denied', 403, 'Retry requires a new approval proposal');
      await enqueue(
        deps.db,
        ctx.tenantId,
        'execute_action',
        `retry:${action.id}:${requireIdempotencyKeyOf(req)}`,
        { caseId: action.caseId, actionId: action.id, retryAuthorized: true },
        runtime.now(),
      );
      return action;
    }, 202),
  );
  r.post(
    '/actions/:actionId/reconcile',
    op('reconcileAction'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const { action } = await runtime.tools.find(ctx, paramOf(req, 'actionId'));
      if (action.state !== 'unknown')
        throw new ProblemError(
          'invalid_transition',
          409,
          'Only unknown outcomes can be reconciled',
        );
      await enqueue(
        deps.db,
        ctx.tenantId,
        'reconcile_action',
        `manual:${ctx.tenantId}:${action.id}:${requireIdempotencyKeyOf(req)}`,
        { caseId: action.caseId, actionId: action.id },
        runtime.now(),
      );
      return action;
    }, 202),
  );
  r.post(
    '/actions/:actionId/cancel',
    op('cancelAction'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const { action, snapshot } = await runtime.tools.find(ctx, paramOf(req, 'actionId'));
      if (action.state === 'cancelled') return action;
      const body = parseBody(req, ReasonRequestSchema);
      await runtime.cases.execute(
        ctx,
        action.caseId,
        { type: 'cancel_action', actionId: action.id, reason: body.reason },
        { ifMatch: snapshot.case.version },
      );
      return (await runtime.tools.find(ctx, action.id)).action;
    }),
  );
  return r;
};
