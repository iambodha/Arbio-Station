import {
  ConversationCreatedSchema,
  ConversationIdSchema,
  ConversationPageSchema,
  ConversationSchema,
  ConversationStatusSchema,
  ConversationTurnPageSchema,
  CreateConversationRequestSchema,
  DeliveryEventsAckSchema,
  EndConversationRequestSchema,
  HandoffSchema,
  IdentityChallengeRequestSchema,
  IdentityChallengeResultSchema,
  RecordDeliveryEventsRequestSchema,
  RequestHandoffRequestSchema,
  SubmitTurnRequestSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { contractOf, parseOperationQuery, route } from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import {
  IDEMPOTENCY_REPLAYED_HEADER,
  parseBody,
  parseParams,
  requireIdempotencyKeyOf,
  sendPage,
  streamFrames,
} from '../http/index.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

const idOf = (req: Request): string =>
  parseParams(req, z.object({ conversationId: ConversationIdSchema })).conversationId;

/**
 * v1 routes of the `conversations` module (x-module: conversations in docs/api/openapi.yaml).
 * Owner: W4 voice & channels (server side of the S2 contract). See docs/architecture/ownership.md.
 * Thin handlers: parse → ConversationService (conversations/service.ts) → contract response.
 */
export const conversationsRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const svc = ops.conversations;
  const keepAlive = deps.heartbeatMs ? { keepAliveMs: deps.heartbeatMs } : {};

  r.post(
    '/conversations',
    op('createConversation'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const created = await svc.create(ctx, parseBody(req, CreateConversationRequestSchema));
      return contractOf(ConversationCreatedSchema, created);
    }, 201),
  );
  r.get(
    '/conversations',
    op('listConversations'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        caseId?: string;
        reservationId?: string;
        channel?: string;
        status?: string;
      }>(req, 'listConversations');
      sendPage(res, ConversationPageSchema, await svc.list(ctx, q));
    }),
  );
  r.get(
    '/conversations/:conversationId',
    op('getConversation'),
    route(async (req, res) =>
      contractOf(ConversationSchema, await svc.get(await ops.context(res), idOf(req))),
    ),
  );
  r.get(
    '/conversations/:conversationId/turns',
    op('listTurns'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{ includeRevisions?: 'true' | 'false' }>(req, 'listTurns');
      sendPage(
        res,
        ConversationTurnPageSchema,
        await svc.listTurns(ctx, idOf(req), {
          includeRevisions: q.includeRevisions === 'true',
          ...(q.cursor ? { cursor: q.cursor } : {}),
          ...(q.limit ? { limit: q.limit } : {}),
        }),
      );
    }),
  );
  r.post(
    '/conversations/:conversationId/turns',
    op('submitTurn'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const ack = await svc.submitTurn(
        ctx,
        idOf(req),
        parseBody(req, SubmitTurnRequestSchema),
        requireIdempotencyKeyOf(req),
      );
      if (ack.duplicate) res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
      return contractOf(TurnAckSchema, ack);
    }, 202),
  );
  r.get(
    '/conversations/:conversationId/events',
    op('streamConversationEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const id = idOf(req);
      await svc.assertReadable(ctx, id);
      await streamFrames(
        req,
        res,
        {
          replay: (cursor) => svc.replayBacklog(ctx, id, cursor),
          subscribe: (listener) => svc.subscribe(ctx, id, listener),
        },
        keepAlive,
      );
    }),
  );
  r.get(
    '/conversations/:conversationId/status',
    op('getConversationStatus'),
    route(async (req, res) =>
      contractOf(ConversationStatusSchema, await svc.status(await ops.context(res), idOf(req))),
    ),
  );
  r.post(
    '/conversations/:conversationId/identity',
    op('completeIdentityChallenge'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const result = await svc.completeIdentity(
        ctx,
        idOf(req),
        parseBody(req, IdentityChallengeRequestSchema),
      );
      return contractOf(IdentityChallengeResultSchema, result);
    }),
  );
  // TODO(W4/W1): needs a private blob store that issues short-lived signed PUT/GET URLs (G-007).
  r.post('/conversations/:conversationId/attachments', op('createAttachment'), notImplemented);
  r.get('/attachments/:attachmentId', op('getAttachment'), notImplemented);
  r.post(
    '/conversations/:conversationId/delivery-events',
    op('recordDeliveryEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const ack = await svc.recordDeliveries(
        ctx,
        idOf(req),
        parseBody(req, RecordDeliveryEventsRequestSchema),
      );
      return contractOf(DeliveryEventsAckSchema, ack);
    }, 202),
  );
  r.post(
    '/conversations/:conversationId/handoff',
    op('requestHandoff'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const handoff = await svc.requestHandoff(
        ctx,
        idOf(req),
        parseBody(req, RequestHandoffRequestSchema),
      );
      return contractOf(HandoffSchema, handoff);
    }, 202),
  );
  r.post(
    '/conversations/:conversationId/end',
    op('endConversation'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const ended = await svc.end(ctx, idOf(req), parseBody(req, EndConversationRequestSchema));
      return contractOf(ConversationSchema, ended);
    }),
  );
  return r;
};
