import { createHash, randomBytes } from 'node:crypto';
import {
  type Attachment,
  AttachmentAccessSchema,
  type AttachmentId,
  AttachmentIdSchema,
  AttachmentSchema,
  AttachmentUploadSchema,
  actorRefOf,
  ConversationCreatedSchema,
  ConversationIdSchema,
  ConversationPageSchema,
  ConversationSchema,
  ConversationStatusSchema,
  ConversationTurnPageSchema,
  CreateAttachmentRequestSchema,
  CreateConversationRequestSchema,
  DeliveryEventsAckSchema,
  EndConversationRequestSchema,
  HandoffSchema,
  hasScopes,
  IdentityChallengeRequestSchema,
  IdentityChallengeResultSchema,
  RecordDeliveryEventsRequestSchema,
  type RequestContext,
  RequestHandoffRequestSchema,
  SubmitTurnRequestSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { contractOf, parseOperationQuery, route } from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { ProblemError } from '../errors.js';
import {
  IDEMPOTENCY_REPLAYED_HEADER,
  parseBody,
  parseParams,
  requireIdempotencyKeyOf,
  sendPage,
  streamFrames,
} from '../http/index.js';
import { op, v1Router } from '../v1/kit.js';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_STORE_ENTRIES = 5_000;
const SIGNED_URL_TTL_MS = 15 * 60 * 1000;

const IMAGE_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);
const AUDIO_MEDIA_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
]);
const DOCUMENT_MEDIA_TYPES = new Set([...IMAGE_MEDIA_TYPES, 'application/pdf']);

const isAllowedAttachmentMediaType = (
  purpose: Attachment['purpose'],
  mediaType: string,
): boolean => {
  switch (purpose) {
    case 'problem_photo':
      return IMAGE_MEDIA_TYPES.has(mediaType);
    case 'audio_recording':
      return AUDIO_MEDIA_TYPES.has(mediaType);
    case 'document':
    case 'receipt':
      return DOCUMENT_MEDIA_TYPES.has(mediaType);
  }
};

/** Pre-schema allowing >10 MiB / arbitrary mediaType strings to reach 413 / 415 checks cleanly. */
const RawCreateAttachmentSchema = z.strictObject({
  purpose: AttachmentSchema.shape.purpose,
  mediaType: z.string().min(1).max(200),
  sizeBytes: z.number().int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

interface StoredAttachment {
  readonly attachment: Attachment;
  readonly conversationId: string;
  readonly reservationId: string | null;
  readonly startedByKey: string;
}

/** Bounded process/module store keyed by `<tenantId>:<attachmentId>` (FIFO eviction when full). */
const attachmentStore = new Map<string, StoredAttachment>();

const attachmentStoreKey = (tenantId: string, attachmentId: string): string =>
  `${tenantId}:${attachmentId}`;

const callerKeyOf = (ctx: RequestContext): string => {
  switch (ctx.actor.kind) {
    case 'guest':
      return `guest:${ctx.actor.reservationId}`;
    case 'staff':
      return `staff:${ctx.actor.staffId}`;
    case 'service':
      return `service:${ctx.actor.serviceId}`;
    default:
      return ctx.actor.kind;
  }
};

const signedAttachmentUrl = (
  direction: 'upload' | 'download',
  tenantId: string,
  attachmentId: string,
  expiresAt: string,
): string => {
  const sig = createHash('sha256')
    .update(`${direction}:${tenantId}:${attachmentId}:${expiresAt}`)
    .digest('hex')
    .slice(0, 32);
  return `https://attachments.arbio-station.local/${direction}/${attachmentId}?expires=${encodeURIComponent(expiresAt)}&sig=${sig}`;
};

const storeAttachment = (entry: StoredAttachment): void => {
  const key = attachmentStoreKey(entry.attachment.tenantId, entry.attachment.id);
  if (!attachmentStore.has(key) && attachmentStore.size >= MAX_ATTACHMENT_STORE_ENTRIES) {
    const oldest = attachmentStore.keys().next().value;
    if (oldest !== undefined) attachmentStore.delete(oldest);
  }
  attachmentStore.set(key, entry);
};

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
  r.post(
    '/conversations/:conversationId/attachments',
    op('createAttachment'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const conversationId = idOf(req);
      const raw = parseBody(req, RawCreateAttachmentSchema);
      const mediaType = raw.mediaType.trim().toLowerCase();
      if (!isAllowedAttachmentMediaType(raw.purpose, mediaType)) {
        throw new ProblemError(
          'unsupported_media_type',
          415,
          `Unsupported media type "${mediaType}" for ${raw.purpose}`,
        );
      }
      if (raw.sizeBytes > MAX_ATTACHMENT_BYTES) {
        throw new ProblemError(
          'payload_too_large',
          413,
          `Attachment exceeds maximum size of ${MAX_ATTACHMENT_BYTES} bytes`,
        );
      }
      const body = CreateAttachmentRequestSchema.parse({ ...raw, mediaType });
      const conversation = await svc.get(ctx, conversationId);
      if (conversation.status === 'ended') {
        throw new ProblemError('conversation_closed', 409, 'The conversation has ended');
      }
      const createdAt = ops.now();
      const expiresAt = new Date(Date.parse(createdAt) + SIGNED_URL_TTL_MS).toISOString();
      const id = `att_${randomBytes(16).toString('hex')}` as AttachmentId;
      const attachment: Attachment = AttachmentSchema.parse({
        id,
        tenantId: ctx.tenantId,
        conversationId: conversation.id,
        caseId: conversation.caseIds[0] ?? conversation.scope.caseId ?? null,
        purpose: body.purpose,
        mediaType: body.mediaType,
        sizeBytes: body.sizeBytes,
        sha256: body.sha256,
        status: 'available',
        retention: body.purpose === 'audio_recording' ? 'audio_7d' : 'case_lifetime',
        uploadedBy: actorRefOf(ctx.actor),
        createdAt,
      });
      storeAttachment({
        attachment,
        conversationId: conversation.id,
        reservationId:
          ctx.actor.kind === 'guest' ? ctx.actor.reservationId : conversation.scope.reservationId,
        startedByKey: callerKeyOf(ctx),
      });
      return contractOf(AttachmentUploadSchema, {
        attachment,
        upload: {
          method: 'PUT',
          url: signedAttachmentUrl('upload', ctx.tenantId, attachment.id, expiresAt),
          headers: { 'content-type': attachment.mediaType },
          expiresAt,
        },
      });
    }, 201),
  );
  r.get(
    '/attachments/:attachmentId',
    op('getAttachment'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { attachmentId } = parseParams(req, z.object({ attachmentId: AttachmentIdSchema }));
      const stored = attachmentStore.get(attachmentStoreKey(ctx.tenantId, attachmentId));
      if (!stored || stored.attachment.tenantId !== ctx.tenantId) {
        throw new ProblemError('not_found', 404, 'Attachment not found');
      }
      const allowed =
        ctx.actor.kind === 'guest'
          ? stored.reservationId !== null &&
            stored.reservationId === ctx.actor.reservationId &&
            hasScopes(ctx, ['conversations:read'])
          : ctx.actor.kind === 'staff'
            ? hasScopes(ctx, ['conversations:read'])
            : ctx.actor.kind === 'service'
              ? stored.startedByKey === callerKeyOf(ctx)
              : false;
      if (!allowed) {
        throw new ProblemError('not_found', 404, 'Attachment not found');
      }
      await svc.assertReadable(ctx, stored.conversationId);
      const expiresAt = new Date(Date.parse(ops.now()) + SIGNED_URL_TTL_MS).toISOString();
      return contractOf(AttachmentAccessSchema, {
        attachment: stored.attachment,
        download:
          stored.attachment.status === 'available'
            ? {
                url: signedAttachmentUrl('download', ctx.tenantId, stored.attachment.id, expiresAt),
                expiresAt,
              }
            : null,
      });
    }),
  );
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
