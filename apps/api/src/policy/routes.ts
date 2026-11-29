import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

/**
 * v1 routes of the `policy` module (x-module: policy in docs/api/openapi.yaml).
 * Owner: W3 operations (policy engine, approvals, learning governance). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const policyRoutes = (_deps: AppDeps): Router => {
  const r = v1Router();
  r.get('/approvals', op('listApprovals'), notImplemented);
  r.get('/approvals/:approvalId', op('getApproval'), notImplemented);
  r.post('/approvals/:approvalId/approve', op('approveApproval'), notImplemented);
  r.post('/approvals/:approvalId/modify', op('modifyApproval'), notImplemented);
  r.post('/approvals/:approvalId/reject', op('rejectApproval'), notImplemented);
  r.post('/approvals/:approvalId/take-over', op('takeOverApproval'), notImplemented);
  r.post('/approvals/batch-approve', op('batchApproveApprovals'), notImplemented);
  r.get('/learning/suggestions', op('listLearningSuggestions'), notImplemented);
  r.post(
    '/learning/suggestions/:suggestionId/approve',
    op('approveLearningSuggestion'),
    notImplemented,
  );
  r.post(
    '/learning/suggestions/:suggestionId/reject',
    op('rejectLearningSuggestion'),
    notImplemented,
  );
  return r;
};
