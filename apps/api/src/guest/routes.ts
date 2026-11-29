import {
  CreateGuestRequestRequestSchema,
  EmptyRequestSchema,
  GuestBackupCodeReleaseSchema,
  GuestCaseDetailSchema,
  GuestCasePageSchema,
  GuestNotificationPageSchema,
  GuestNotificationSchema,
  GuestReplyRequestSchema,
  GuestRequestPageSchema,
  GuestRequestSchema,
  GuestStaySchema,
  PageQuerySchema,
  type RequestContext,
  TurnAckSchema,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { and, desc, eq } from 'drizzle-orm';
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
import { openSse } from '../http/sse.js';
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

export const guestServiceOf = (deps: AppDeps): GuestService => {
  let service = services.get(deps);
  if (!service) {
    const now = () => deps.clock.now();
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
        return ops.conversations.submitTurn(
          ctx,
          conversationId,
          {
            schemaVersion: 1,
            turnId: stableId('trn', key),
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
          key,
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

export const guestRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const svc = () => guestServiceOf(deps);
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
        now: deps.clock.now(),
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
  r.get('/guest/events', op('streamGuestEvents'), async (_req, res) => {
    const ctx = await ctxOf(res);
    const sse = openSse(res);
    const seen = new Set<string>();
    let closed = false;
    sse.onClose(() => {
      closed = true;
    });
    const publish = async () => {
      const page = await svc().listNotifications(ctx, { limit: 50 });
      for (const notification of [...page.data].reverse()) {
        if (seen.has(notification.id)) continue;
        seen.add(notification.id);
        if (
          !sse.send({
            id: notification.id,
            event: 'guest.notification',
            data: JSON.stringify(notification),
          })
        )
          return;
      }
    };
    await publish();
    const timer = setInterval(() => {
      void publish().catch(() => undefined);
      sse.comment('ping');
      if (closed) clearInterval(timer);
    }, 2000);
    timer.unref();
  });
  return r;
};
