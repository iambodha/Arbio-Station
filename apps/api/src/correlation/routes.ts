import {
  type ProblemCategory,
  ProblemIdSchema,
  ProblemPageSchema,
  ProblemSchema,
} from '@arbio-station/contracts';
import type { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import {
  caseIdOf,
  contractOf,
  pageOfArray,
  parseOperationQuery,
  route,
} from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { parseParams, sendPage } from '../http/index.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `correlation` module (x-module: correlation in docs/api/openapi.yaml).
 * Owner: W3 operations (problem/case/incident correlation). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const correlationRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const { cases } = ops;

  r.get(
    '/cases/:caseId/problems',
    op('listCaseProblems'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery(req, 'listCaseProblems');
      const s = await cases.snapshot(ctx, caseId);
      sendPage(res, ProblemPageSchema, pageOfArray(s.problems, q, ['problems', caseId]));
    }),
  );
  // TODO(W3a/packages/tickets): moving a problem between cases and marking duplicates need
  // core commands (remove/move problem) that decideCase does not have yet.
  r.post('/cases/:caseId/problems', op('linkCaseProblem'), notImplemented);
  r.post('/cases/:caseId/problems/:problemId/unlink', op('unlinkCaseProblem'), notImplemented);

  r.get(
    '/problems',
    op('listProblems'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        caseId?: string;
        reservationId?: string;
        unitId?: string;
        status?: string;
        category?: ProblemCategory;
      }>(req, 'listProblems');
      const problems = (await cases.problems(ctx, q.reservationId ?? null))
        .filter(
          (p) =>
            (!q.caseId || p.caseId === q.caseId) &&
            (!q.unitId || p.unitId === q.unitId) &&
            (!q.status || p.status === q.status) &&
            (!q.category || p.fingerprint.category === q.category),
        )
        .sort(
          (a, b) => b.lastReportedAt.localeCompare(a.lastReportedAt) || a.id.localeCompare(b.id),
        );
      const { cursor: _cursor, limit: _limit, ...filter } = q;
      sendPage(res, ProblemPageSchema, pageOfArray(problems, q, ['problems', filter]));
    }),
  );

  r.get(
    '/problems/:problemId',
    op('getProblem'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { problemId } = parseParams(req, z.object({ problemId: ProblemIdSchema }));
      return contractOf(ProblemSchema, await cases.problem(ctx, problemId));
    }),
  );
  r.post('/problems/:problemId/mark-duplicate', op('markProblemDuplicate'), notImplemented);

  // TODO(W1/W3a): incidents need a durable, audited store (CorrelationRepository.saveIncident
  // is "owned by the evidence adapter"); none exists yet, so incidents stay 501.
  r.get('/incidents', op('listIncidents'), notImplemented);
  r.post('/incidents', op('openIncident'), notImplemented);
  r.get('/incidents/:incidentId', op('getIncident'), notImplemented);
  r.post('/incidents/:incidentId/cases', op('linkIncidentCase'), notImplemented);
  r.post('/incidents/:incidentId/cases/:caseId/unlink', op('unlinkIncidentCase'), notImplemented);
  r.post('/incidents/:incidentId/status', op('updateIncidentStatus'), notImplemented);
  return r;
};
