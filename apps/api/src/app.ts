import { randomUUID } from 'node:crypto';
import {
  type ArbioDataSource,
  type Clock,
  GUEST_OWNER_TEAM,
  ReservationIdSchema,
} from '@arbio-station/tickets';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { auditRoutes } from './audit/routes.js';
import type { Auth } from './auth/better-auth.js';
import { checkInLookupFrom, type GuestTokens, requireGuest } from './auth/guest-token.js';
import { authRoutes } from './auth/routes.js';
import { requireStaff, requireStaffRole, staffIdentityOf } from './auth/staff.js';
import { type AppContext, type AppEnv, staffActorOf } from './context.js';
import type { Db } from './db/client.js';
import { recordIntake } from './db/intake-log.js';
import type { Env } from './env.js';
import { ApiError, createErrorHandler, notFoundHandler } from './errors.js';
import type { Logger } from './logging/logger.js';
import { type BodyLimits, DEFAULT_BODY_LIMITS, requestSizeLimit } from './security/body-limit.js';
import { createClientIpResolver } from './security/client-ip.js';
import { noStore, securityHeaders } from './security/headers.js';
import {
  createMemoryReplayCache,
  type ReplayCache,
  requireWebhookSignature,
} from './security/hmac.js';
import { corsPolicy, originGuard } from './security/origin.js';
import {
  createMemoryRateLimiter,
  RATE_LIMITS,
  type RateLimiter,
  type RateLimitRule,
  rateLimit,
} from './security/rate-limit.js';
import type { ZenHooks } from './security/zen.js';
import { demoRoutes } from './station/demo-routes.js';
import { guestRoutes } from './station/guest-routes.js';
import type { StationHolder } from './station/holder.js';
import { intakeRoutes, staffRoutes } from './station/routes.js';
import type { EventBus } from './stream/bus.js';
import { streamRoutes } from './stream/routes.js';
import { createV1Router } from './v1/router.js';

export interface AppDeps {
  readonly env: Env;
  readonly db: Db;
  readonly auth: Auth;
  readonly bus: EventBus;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly guestTokens: GuestTokens;
  /**
   * The tickets core on the event store (intake, inbox, decisions, ticket tree, buildings,
   * guest status). Without it only the infrastructure routes are mounted (auth, audit, stream).
   */
  readonly station?: StationHolder;
  /** The data pack (demo controls replay its situations). */
  readonly pack?: ArbioDataSource;
  /** Aikido Zen hooks (production entry point only). */
  readonly zen?: ZenHooks;
  readonly rateLimiter?: RateLimiter;
  readonly rateLimits?: Partial<Record<keyof typeof RATE_LIMITS, RateLimitRule>>;
  readonly replayCache?: ReplayCache;
  readonly bodyLimits?: BodyLimits;
  readonly heartbeatMs?: number;
  readonly clientIp?: (c: AppContext) => string;
  /** Integration mount point: add routes behind the guards (see RouteKit). */
  readonly extend?: (app: Hono<AppEnv>, kit: RouteKit) => void;
}

/** Guards for routes added at integration. All throw typed ApiErrors. */
export interface RouteKit {
  /** 2FA-verified staff → c.var.staffActor (use staffActorOf(c)). */
  readonly requireStaff: MiddlewareHandler<AppEnv>;
  /** Guest token → c.var.guestActor (use guestActorOf(c) / assertOwnReservation). */
  readonly requireGuest: MiddlewareHandler<AppEnv>;
  /** HMAC-signed webhook → c.var.rawBody. Already applied to /intake/*. */
  readonly requireWebhook: MiddlewareHandler<AppEnv>;
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

const GuestLinkBodySchema = z.strictObject({ reservationId: ReservationIdSchema });

/**
 * POST /intake/guest-token (signed): the voice server asks for a guest token for a conversation
 * it verified. Only these two verification kinds exist; an unconfirmed phone match gets nothing.
 */
const VoiceGuestTokenBodySchema = z.strictObject({
  reservationId: ReservationIdSchema,
  verification: z.enum(['web_guest_token', 'phone_booking_ref_confirmed']),
  /** Voice session id, for the audit receipt only. */
  conversationId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
});
/** Voice tokens live for one call, not the whole stay. */
export const VOICE_GUEST_TOKEN_TTL_MS = 60 * 60 * 1000;
/** And only around the stay: from one day before check-in (check-out + 24 h is the end). */
const VOICE_GUEST_TOKEN_BEFORE_ARRIVAL_MS = 24 * 60 * 60 * 1000;

/** Request id (X-Request-Id) and one structured access-log line per request. */
const requestContext =
  (logger: Logger, clock: Clock): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const incoming = c.req.header('x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    c.set('requestId', requestId);
    const started = clock.now().getTime();
    await next();
    c.res.headers.set('X-Request-Id', requestId);
    logger.info('request', {
      requestId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: clock.now().getTime() - started,
    });
  };

/** Tells Zen who is calling (opaque ids only) before its middleware runs. Never throws. */
const identifyForZen =
  (deps: AppDeps, zen: ZenHooks): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    try {
      const bearer = /^Bearer (.+)$/.exec(c.req.header('authorization') ?? '')?.[1];
      if (bearer) {
        const claims = await deps.guestTokens.verify(bearer);
        zen.setUser({ id: `guest:${claims.reservationId}` });
      } else {
        const identity = await staffIdentityOf(c, deps.auth);
        if (identity.status !== 'none') zen.setUser({ id: `staff:${identity.userId}` });
      }
    } catch {
      // Invalid credentials are rejected by the route guards, not here.
    }
    await next();
  };

/**
 * Builds the API. Everything is injected (db, auth, bus, clock, env, logger) so tests run
 * in-process with app.request(). Middleware order matters and is fixed here:
 * request id/log → security headers → origin allowlist + CORS → body size limit →
 * local rate limits → (Zen identify + Zen) → routes.
 */
export const createApp = (deps: AppDeps): Hono<AppEnv> => {
  const { env, db, auth, bus, clock, logger } = deps;
  const clientIp = deps.clientIp ?? createClientIpResolver(env.trustProxy);
  const limiter = deps.rateLimiter ?? createMemoryRateLimiter(clock);
  const limits = { ...RATE_LIMITS, ...deps.rateLimits };
  const limit = (bucket: keyof typeof RATE_LIMITS) =>
    rateLimit({ limiter, rule: limits[bucket], bucket, keyOf: clientIp });

  const kit: RouteKit = {
    requireStaff: requireStaff(auth),
    requireGuest: requireGuest(deps.guestTokens),
    requireWebhook: requireWebhookSignature({
      secret: env.intakeWebhookSecret,
      clock,
      replayCache: deps.replayCache ?? createMemoryReplayCache(clock),
    }),
  };

  const app = new Hono<AppEnv>();
  app.onError(createErrorHandler(logger));
  app.notFound(notFoundHandler);

  app.use('*', requestContext(logger, clock));
  app.use('*', securityHeaders());
  app.use('*', noStore());
  app.use('*', originGuard(env.allowedOrigins));
  app.use('*', corsPolicy(env.allowedOrigins));
  app.use('*', requestSizeLimit(deps.bodyLimits ?? DEFAULT_BODY_LIMITS));

  app.use('/auth/sign-in/*', limit('signIn'));
  app.use('/auth/two-factor/*', limit('twoFactor'));
  app.use('/auth/*', limit('auth'));
  app.use('/guest/*', limit('guest'));
  app.use('/intake/guest-token', limit('guestToken'));
  app.use('/v1/auth/sign-in/*', limit('signIn'));
  app.use('/v1/auth/two-factor/*', limit('twoFactor'));
  app.use('/v1/auth/*', limit('auth'));
  app.use('/v1/guest/*', limit('guest'));

  if (deps.zen) {
    app.use('*', identifyForZen(deps, deps.zen));
    deps.zen.addHonoMiddleware(app);
  }

  // Public.
  app.get('/health', (c) => c.json({ status: 'ok', demoMode: env.demoMode }));

  // Staff auth (Better Auth, allowlisted endpoints only).
  app.route('/auth', authRoutes(auth, clientIp));

  // Staff (2FA-verified).
  app.get('/me', kit.requireStaff, (c) => c.json({ actor: staffActorOf(c) }));
  // A guest link for one reservation (sent by Guest Communication). The token is returned once
  // and never logged; it is valid until check-out + 24 h.
  // Only Guest Communication (who talks to guests) or a lead issues links; each is audited on
  // the station stream (GuestLinkIssued: who, for which reservation, link id, expiry).
  app.post('/guest-links', kit.requireStaff, async (c) => {
    const actor = staffActorOf(c);
    if (actor.team !== GUEST_OWNER_TEAM && !actor.roles.includes('lead')) {
      throw new ApiError(403, 'FORBIDDEN', 'Only Guest Communication or a lead issues guest links');
    }
    const body = GuestLinkBodySchema.parse(await c.req.json().catch(() => ({})));
    const issued = await deps.guestTokens.issue(body.reservationId);
    await deps.station?.current().recordGuestLink(actor, {
      reservationId: issued.reservationId,
      linkId: issued.jti,
      expiresAt: issued.expiresAt,
    });
    logger.info('guest link issued', {
      reservationId: issued.reservationId,
      issuedBy: actor.staffId,
      linkId: issued.jti,
    });
    return c.json({ token: issued.token, expiresAt: issued.expiresAt.toISOString() }, 201);
  });
  app.use('/stream', kit.requireStaff);
  app.route('/stream', streamRoutes({ bus, clock, heartbeatMs: deps.heartbeatMs }));
  app.use('/audit/*', kit.requireStaff);
  // Events and read tables live in the station's database (the same one outside demo mode).
  app.route(
    '/audit',
    auditRoutes(() => deps.station?.db() ?? db),
  );
  const station = deps.station;
  if (station) {
    for (const path of [
      '/inbox',
      '/decisions',
      '/queue',
      '/approvals',
      '/tickets/*',
      '/buildings',
      '/buildings/*',
      '/learning',
      '/learning/*',
    ]) {
      app.use(path, kit.requireStaff);
    }
    app.route('/', staffRoutes(station));
  }

  // Signed webhooks.
  app.use('/intake/*', kit.requireWebhook);
  // A short-lived guest token for a conversation the voice server verified (INTEGRATION.md §4).
  // Audited as an insert-only intake_log receipt (link id, never the token); never logged.
  app.post('/intake/guest-token', async (c) => {
    const raw = c.get('rawBody');
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : '') as unknown;
    } catch {
      throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
    }
    const body = VoiceGuestTokenBodySchema.parse(parsed);
    const issued = await deps.guestTokens.issue(body.reservationId, {
      maxTtlMs: VOICE_GUEST_TOKEN_TTL_MS,
      ...(deps.pack
        ? {
            checkInOf: checkInLookupFrom(deps.pack),
            notBeforeArrivalMs: VOICE_GUEST_TOKEN_BEFORE_ARRIVAL_MS,
          }
        : {}),
    });
    await recordIntake(deps.station?.db() ?? db, {
      key: `guest-token:${issued.jti}`,
      kind: 'guest_token',
      ticketId: null,
      payload: {
        reservationId: issued.reservationId,
        verification: body.verification,
        linkId: issued.jti,
        conversationId: body.conversationId ?? null,
        expiresAt: issued.expiresAt.toISOString(),
      },
      receivedAt: clock.now().toISOString(),
    });
    logger.info('voice guest token issued', {
      reservationId: issued.reservationId,
      verification: body.verification,
      linkId: issued.jti,
    });
    return c.json({ token: issued.token, expiresAt: issued.expiresAt.toISOString() }, 201);
  });
  if (station) app.route('/intake', intakeRoutes(station));

  // Guests (token scoped to one reservation).
  app.use('/guest/*', kit.requireGuest);
  if (station) app.route('/guest', guestRoutes(station));

  // Demo controls: only with DEMO_MODE=true, only for leads (2FA-verified like every staff route).
  if (station && deps.pack && env.demoMode) {
    app.use('/demo/*', kit.requireStaff, requireStaffRole('lead'));
    app.route('/demo', demoRoutes(station, deps.pack, bus));
  }

  // The one API (docs/api/openapi.yaml). Every operation is registered; unimplemented ones answer
  // 501 problem+json. Legacy routes above stay until their clients move to /v1.
  app.route('/v1', createV1Router(deps));

  deps.extend?.(app, kit);
  return app;
};
