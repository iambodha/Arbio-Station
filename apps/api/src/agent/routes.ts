import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `agent` module (x-module: agent in docs/api/openapi.yaml).
 * Owner: W2 intelligence (the one planner, runs, copilot). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const agentRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.post('/cases/:caseId/agent-runs', op('startAgentRun'), notImplemented);
  r.get('/agent-runs', op('listAgentRuns'), notImplemented);
  r.get('/agent-runs/:runId', op('getAgentRun'), notImplemented);
  r.get('/agent-runs/:runId/events', op('streamAgentRunEvents'), notImplemented);
  r.post('/agent-runs/:runId/cancel', op('cancelAgentRun'), notImplemented);
  r.post('/cases/:caseId/copilot/messages', op('postCopilotMessage'), notImplemented);
  r.get('/cases/:caseId/copilot/messages', op('listCopilotMessages'), notImplemented);
  r.get('/cases/:caseId/copilot/events', op('streamCopilotEvents'), notImplemented);
  return r;
};
