import { Hono } from 'hono';
import type { AppDeps } from '../app.js';
import { notImplemented, op, type V1Env } from '../v1/kit.js';

/**
 * v1 routes of the `conversations` module (x-module: conversations in docs/api/openapi.yaml).
 * Owner: W4 voice & channels (server side of the S2 contract). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const conversationsRoutes = (_deps: AppDeps): Hono<V1Env> => {
  const r = new Hono<V1Env>();
  r.post('/conversations', op('createConversation'), notImplemented);
  r.get('/conversations', op('listConversations'), notImplemented);
  r.get('/conversations/:conversationId', op('getConversation'), notImplemented);
  r.get('/conversations/:conversationId/turns', op('listTurns'), notImplemented);
  r.post('/conversations/:conversationId/turns', op('submitTurn'), notImplemented);
  r.get('/conversations/:conversationId/events', op('streamConversationEvents'), notImplemented);
  r.get('/conversations/:conversationId/status', op('getConversationStatus'), notImplemented);
  r.post(
    '/conversations/:conversationId/identity',
    op('completeIdentityChallenge'),
    notImplemented,
  );
  r.post('/conversations/:conversationId/attachments', op('createAttachment'), notImplemented);
  r.get('/attachments/:attachmentId', op('getAttachment'), notImplemented);
  r.post(
    '/conversations/:conversationId/delivery-events',
    op('recordDeliveryEvents'),
    notImplemented,
  );
  r.post('/conversations/:conversationId/handoff', op('requestHandoff'), notImplemented);
  r.post('/conversations/:conversationId/end', op('endConversation'), notImplemented);
  return r;
};
