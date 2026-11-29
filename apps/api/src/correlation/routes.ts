import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `correlation` module (x-module: correlation in docs/api/openapi.yaml).
 * Owner: W3 operations (problem/case/incident correlation). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const correlationRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.get('/cases/:caseId/problems', op('listCaseProblems'), notImplemented);
  r.post('/cases/:caseId/problems', op('linkCaseProblem'), notImplemented);
  r.post('/cases/:caseId/problems/:problemId/unlink', op('unlinkCaseProblem'), notImplemented);
  r.get('/problems', op('listProblems'), notImplemented);
  r.get('/problems/:problemId', op('getProblem'), notImplemented);
  r.post('/problems/:problemId/mark-duplicate', op('markProblemDuplicate'), notImplemented);
  r.get('/incidents', op('listIncidents'), notImplemented);
  r.post('/incidents', op('openIncident'), notImplemented);
  r.get('/incidents/:incidentId', op('getIncident'), notImplemented);
  r.post('/incidents/:incidentId/cases', op('linkIncidentCase'), notImplemented);
  r.post('/incidents/:incidentId/cases/:caseId/unlink', op('unlinkIncidentCase'), notImplemented);
  r.post('/incidents/:incidentId/status', op('updateIncidentStatus'), notImplemented);
  return r;
};
