import {
  CreateGuestRequestRequestSchema,
  EmptyRequestSchema,
  eventEnvelope,
  GuestBackupCodeReleaseSchema,
  GuestCaseDetailSchema,
  GuestCasePageSchema,
  GuestNotificationPageSchema,
  GuestNotificationSchema,
  GuestReplyRequestSchema,
  GuestRequestPageSchema,
  GuestRequestSchema,
  GuestStaySchema,
  GuestStreamEventSchema,
  PageQuerySchema,
  type RequestContext,
  TurnAckSchema,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { z } from 'zod';
import type { AppDeps } from '../app.js';
import { operationsOf } from '../composition/operations.js';
import { conversationSessions } from '../conversations/schema.js';
import { type AccessSecretCipher, accessSecretCipherFromEnv } from '../db/access-secrets.js';
import { ProblemError } from '../errors.js';
import { jsonBodyOf } from '../http/body.js';
import { requireIdempotencyKeyOf } from '../http/idempotency.js';
import { paramOf, queryOf } from '../http/request.js';
import { openSse, resumeCursorOf } from '../http/sse.js';
import { stableId } from '../tools/index.js';
import { op, v1Router } from '../v1/kit.js';
import { createGuestServiceFromCore } from './composition.js';
import type { GuestConversationPort } from './conversation-port.js';
import { GuestError } from './errors.js';
import type { GuestService } from './service.js';
import { resolveGuestContext } from './session.js';

/**
 * v1 routes of the `guest` module (x-module: guest in docs/api/openapi.yaml).
 * Owner: W6 guest portal (server-side guest projections). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 *
 * op() already admitted a guest bearer (signature, expiry, revocation) and checked the scopes;
 * every handler then binds it to tenant + reservation + stay window (resolveGuestContext) and
 * calls the framework-agnostic GuestService. Responses are re-validated against the contract.
 */

/** Vault cipher from ACCESS_SECRETS_KEY; null when unset (no wifi, backup code → 503). */
const cipherFromEnv = (): AccessSecretCipher | null => {
  try {
    return accessSecretCipherFromEnv();
  } catch {
    return null;
  }
};

/**
 * The guest service of one app (memoised per AppDeps). The CaseService here is a reader over the
 * same tables the composition root writes; guest calls never write case state themselves.
 * TODO(integration): take the shared CaseService / conversations port from the composition root
 * once AppDeps carries them (rb/routes-a `operationsOf(deps)`, W4 conversations).
 */
const services = new WeakMap<AppDeps, GuestService>();

/** Integration/test hook: serve this app's guest routes with a composed GuestService. */
export const bindGuestService = (deps: AppDeps, service: GuestService): void => {
  services.set(deps, service);
};

const clockNowOf =
  (deps: AppDeps): (() => Date) =>
  () =>
    (deps.station?.demoClock() ?? deps.clock).now();

export const guestServiceOf = (deps: AppDeps): GuestService => {
  let service = services.get(deps);
  if (!service) {
    const now = clockNowOf(deps);
    const ops = operationsOf(deps);
    const conversations: GuestConversationPort = {
      async submitGuestTurn(ctx, turn, key) {
        const actor = ctx.actor.kind === 'guest' ? ctx.actor : null;
        const [existing] = actor
          ? await deps.db
              .select({ id: conversationSessions.conversationId })
              .from(conversationSessions)
              .where(
                and(
                  eq(conversationSessions.tenantId, ctx.tenantId),
                  eq(conversationSessions.reservationId, actor.reservationId),
                  eq(conversationSessions.status, 'active'),
                  sql`${conversationSessions.conversation}->>'channel' = 'web_chat'`,
                ),
              )
              .orderBy(desc(conversationSessions.createdAt))
              .limit(1)
          : [];
        const conversationId =
          existing?.id ??
          (
            await ops.conversations.create(ctx, {
              channel: 'web_chat',
              ...(turn.language ? { language: turn.language } : {}),
            })
          ).conversation.id;
        const turnId = stableId('trn', actor ? `${actor.reservationId}:${key}` : key);
        return ops.conversations.submitTurn(
          ctx,
          conversationId,
          {
            schemaVersion: 1,
            turnId,
            revision: 1,
            speaker: 'guest',
            text: {
              original: turn.text,
              ...(turn.language ? { language: turn.language } : {}),
            },
            final: true,
            observedAt: turn.observedAt,
            ...(turn.signal ? { signal: turn.signal } : {}),
            ...(turn.about ? { about: turn.about } : {}),
            ...(turn.attachmentIds ? { attachmentIds: [...turn.attachmentIds] } : {}),
            ...(turn.report ? { report: turn.report } : {}),
          },
          `${turnId}:1`,
        );
      },
    };
    service = createGuestServiceFromCore(
      { cases: ops.cases, context: ops.contextService },
      {
        db: deps.db,
        cipher: cipherFromEnv(),
        now,
        conversations,
        onForwardError: (error) =>
          deps.logger.warn('guest request hand-off failed', {
            errorName: error instanceof Error ? error.name : 'unknown',
          }),
      },
    );
    services.set(deps, service);
  }
  return service;
};

const problemOf = (e: unknown): unknown => {
  if (e instanceof GuestError) return new ProblemError(e.type, e.status, e.detail);
  if (e instanceof OperationsError) {
    if (e.code === 'not_found' || e.code === 'forbidden')
      return new ProblemError('not_found', 404, 'Not found');
    if (e.code === 'invalid_transition')
      return new ProblemError('invalid_transition', 409, e.message);
    if (e.code === 'validation_failed') return new ProblemError('unprocessable', 422, e.message);
  }
  return e;
};

type Handler = (req: Request, res: Response, ctx: RequestContext) => Promise<unknown>;

const MAX_GUEST_EVENT_STREAMS = 100;
const MAX_GUEST_STREAMS_PER_RESERVATION = 5;
const MAX_GUEST_STREAM_QUEUED_BYTES = 64 * 1024;
const MAX_GUEST_STREAM_QUEUED_FRAMES = 100;
const MAX_GUEST_SEEN_NOTIFICATIONS = 500;

export const guestRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const svc = () => guestServiceOf(deps);
  const now = clockNowOf(deps);
  let activeGuestStreams = 0;
  const streamsByReservation = new Map<string, number>();
  const ctxOf = async (res: Response): Promise<RequestContext> => {
    const principal = res.locals.principal;
    if (principal?.kind !== 'guest') {
      throw new ProblemError('guest_token_invalid', 401, 'Guest token required');
    }
    // The tenant claim of the credential, once guest tokens carry one (rb/routes-a): it must then
    // match the reservation's tenant. Without it the reservation's unique tenant is used.
    const claim = 'tenantId' in principal ? principal.tenantId : undefined;
    return resolveGuestContext(
      deps.db,
      {
        reservationId: principal.actor.reservationId,
        sessionId: principal.actor.sessionId ?? 'guest-link',
        ...(typeof claim === 'string' ? { tenantId: claim } : {}),
      },
      {
        now: now(),
        ...(res.locals.requestId ? { correlationId: res.locals.requestId } : {}),
      },
    );
  };
  /** Runs a handler and sends its result, validated by the operation's success schema. */
  const handle =
    (schema: z.ZodType, status: number, fn: Handler): RequestHandler =>
    async (req, res) => {
      let body: unknown;
      try {
        body = await fn(req, res, await ctxOf(res));
      } catch (e) {
        throw problemOf(e);
      }
      const checked = schema.safeParse(body);
      if (!checked.success)
        throw new ProblemError('internal_error', 500, 'Response failed contract validation');
      res.status(status).json(checked.data);
    };
  const page = (req: Request) => PageQuerySchema.parse(queryOf(req));

  r.get(
    '/guest/stay',
    op('getGuestStay'),
    handle(GuestStaySchema, 200, (_req, _res, ctx) => svc().stay(ctx)),
  );
  r.get(
    '/guest/cases',
    op('listGuestCases'),
    handle(GuestCasePageSchema, 200, (req, _res, ctx) => svc().listCases(ctx, page(req))),
  );
  r.get(
    '/guest/cases/:caseId',
    op('getGuestCase'),
    handle(GuestCaseDetailSchema, 200, (req, _res, ctx) =>
      svc().getCase(ctx, paramOf(req, 'caseId')),
    ),
  );
  r.post(
    '/guest/cases/:caseId/replies',
    op('replyToGuestCase'),
    handle(TurnAckSchema, 202, (req, _res, ctx) =>
      svc().reply(
        ctx,
        paramOf(req, 'caseId'),
        GuestReplyRequestSchema.parse(jsonBodyOf(req)),
        requireIdempotencyKeyOf(req),
      ),
    ),
  );
  r.get(
    '/guest/requests',
    op('listGuestRequests'),
    handle(GuestRequestPageSchema, 200, (req, _res, ctx) => svc().listRequests(ctx, page(req))),
  );
  r.post(
    '/guest/requests',
    op('createGuestRequest'),
    handle(GuestRequestSchema, 202, (req, _res, ctx) =>
      svc().createRequest(
        ctx,
        CreateGuestRequestRequestSchema.parse(jsonBodyOf(req)),
        requireIdempotencyKeyOf(req),
      ),
    ),
  );
  r.post(
    '/guest/requests/:requestId/cancel',
    op('cancelGuestRequest'),
    handle(GuestRequestSchema, 200, (req, _res, ctx) => {
      EmptyRequestSchema.parse(jsonBodyOf(req));
      return svc().cancelRequest(ctx, paramOf(req, 'requestId'));
    }),
  );
  r.get(
    '/guest/notifications',
    op('listGuestNotifications'),
    handle(GuestNotificationPageSchema, 200, (req, _res, ctx) =>
      svc().listNotifications(ctx, page(req)),
    ),
  );
  r.post(
    '/guest/notifications/:notificationId/read',
    op('markGuestNotificationRead'),
    handle(GuestNotificationSchema, 200, (req, _res, ctx) => {
      EmptyRequestSchema.parse(jsonBodyOf(req));
      return svc().markNotificationRead(ctx, paramOf(req, 'notificationId'));
    }),
  );
  r.post(
    '/guest/backup-code',
    op('revealBackupCode'),
    handle(GuestBackupCodeReleaseSchema, 200, (req, _res, ctx) => {
      EmptyRequestSchema.parse(jsonBodyOf(req));
      return svc().revealBackupCode(ctx);
    }),
  );
  r.get('/guest/events', op('streamGuestEvents'), async (req, res) => {
    let ctx: RequestContext;
    const cursor = resumeCursorOf(req);
    try {
      ctx = await ctxOf(res);
    } catch (e) {
      throw problemOf(e);
    }
    const reservationId = ctx.actor.kind === 'guest' ? ctx.actor.reservationId : 'unknown';
    const reservationStreams = streamsByReservation.get(reservationId) ?? 0;
    if (
      activeGuestStreams >= MAX_GUEST_EVENT_STREAMS ||
      reservationStreams >= MAX_GUEST_STREAMS_PER_RESERVATION
    ) {
      throw new ProblemError('rate_limited', 429, 'Too many open event streams', {
        headers: { 'Retry-After': '5' },
      });
    }
    activeGuestStreams += 1;
    streamsByReservation.set(reservationId, reservationStreams + 1);
    const sse = openSse(res, {
      maxQueuedBytes: MAX_GUEST_STREAM_QUEUED_BYTES,
      maxQueuedFrames: MAX_GUEST_STREAM_QUEUED_FRAMES,
    });
    const seen = new Set<string>();
    let closed = false;
    let publishing = false;
    let initialReplay = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cleaned = false;
    const cursorCaseTimestamp = cursor?.startsWith('cas.')
      ? /^cas\.[^.]+\.[^.]+\.(.+)$/.exec(cursor)?.[1]
      : undefined;
    const rememberSeen = (id: string) => {
      if (seen.has(id)) return;
      if (seen.size >= MAX_GUEST_SEEN_NOTIFICATIONS) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.add(id);
    };
    const collectFrames = async () => {
      const [notificationsPage, casesPage] = await Promise.all([
        svc().listNotifications(ctx, { limit: 200 }),
        svc().listCases(ctx, { limit: 200 }),
      ]);
      const frames = [
        ...[...notificationsPage.data].reverse().map((notification) =>
          GuestStreamEventSchema.parse({
            ...eventEnvelope(notification.id, 'notification.created'),
            occurredAt: notification.createdAt,
            data: { notification },
          }),
        ),
        ...[...casesPage.data].reverse().map((guestCase) => {
          const id = `cas.${guestCase.caseId}.${guestCase.status}.${guestCase.updatedAt}`;
          return GuestStreamEventSchema.parse({
            ...eventEnvelope(id, 'case.updated'),
            occurredAt: guestCase.updatedAt,
            data: { guestCase },
          });
        }),
      ];
      frames.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
      return frames;
    };
    const publish = async () => {
      if (closed || publishing) return;
      publishing = true;
      try {
        const frames = await collectFrames();
        if (closed) return;
        if (initialReplay) {
          initialReplay = false;
          if (cursor && cursor !== '0') {
            const idx = frames.findIndex((f) => f.id === cursor);
            if (idx >= 0) {
              for (const prior of frames.slice(0, idx + 1)) rememberSeen(prior.id);
            } else if (cursorCaseTimestamp) {
              for (const prior of frames) {
                if (prior.occurredAt <= cursorCaseTimestamp) rememberSeen(prior.id);
              }
            }
          }
        }
        for (const frame of frames) {
          if (seen.has(frame.id)) continue;
          rememberSeen(frame.id);
          if (
            !sse.send({
              id: frame.id,
              event: frame.type,
              data: JSON.stringify(frame),
            })
          ) {
            return;
          }
        }
      } finally {
        publishing = false;
      }
    };
    const unsubscribe = operationsOf(deps).events.subscribeNotices(ctx.tenantId, () => {
      void publish().catch(() => undefined);
    });
    sse.onClose(() => {
      if (cleaned) return;
      cleaned = true;
      closed = true;
      unsubscribe();
      if (timer !== undefined) clearInterval(timer);
      activeGuestStreams -= 1;
      const remaining = (streamsByReservation.get(reservationId) ?? 1) - 1;
      if (remaining <= 0) streamsByReservation.delete(reservationId);
      else streamsByReservation.set(reservationId, remaining);
    });
    await publish();
    if (closed) return;
    timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      void publish().catch(() => undefined);
      sse.comment('ping');
    }, deps.heartbeatMs ?? 2000);
    timer.unref();
  });
  return r;
};
