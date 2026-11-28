import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `cases` module (x-module: cases in docs/api/openapi.yaml).
 * Owner: W3 operations (case service, projections for the operations table/workspace). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const casesRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.get('/cases', op('listCases'), notImplemented);
  r.get('/cases/:caseId', op('getCaseWorkspace'), notImplemented);
  r.get('/cases/:caseId/timeline', op('listCaseTimeline'), notImplemented);
  r.get('/cases/:caseId/events', op('streamCaseEvents'), notImplemented);
  r.get('/events', op('streamStaffEvents'), notImplemented);
  r.post('/cases/:caseId/claim', op('claimCase'), notImplemented);
  r.post('/cases/:caseId/release', op('releaseCase'), notImplemented);
  r.post('/cases/:caseId/handover', op('handoverCase'), notImplemented);
  r.post('/cases/:caseId/handover/accept', op('acceptHandover'), notImplemented);
  r.post('/cases/:caseId/handover/decline', op('declineHandover'), notImplemented);
  r.post('/cases/:caseId/escalate', op('escalateCase'), notImplemented);
  r.post('/cases/:caseId/cancel', op('cancelCase'), notImplemented);
  r.post('/cases/:caseId/reopen', op('reopenCase'), notImplemented);
  r.post('/cases/:caseId/agent-mode', op('setCaseAgentMode'), notImplemented);
  r.post(
    '/cases/:caseId/subtickets/:subticketId/complete',
    op('completeSubticket'),
    notImplemented,
  );
  r.post('/cases/:caseId/notes', op('addCaseNote'), notImplemented);
  r.get('/cases/:caseId/notes', op('listCaseNotes'), notImplemented);
  r.get('/case-views', op('listSavedViews'), notImplemented);
  r.post('/case-views', op('createSavedView'), notImplemented);
  r.delete('/case-views/:viewId', op('deleteSavedView'), notImplemented);
  return r;
};
