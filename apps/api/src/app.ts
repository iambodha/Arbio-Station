import { randomUUID } from 'node:crypto';
import type { Clock } from '@arbio-station/tickets';
import { Hono, type MiddlewareHandler } from 'hono';
import { auditRoutes } from './audit/routes.js';
import type { Auth } from './auth/better-auth.js';
import { type GuestTokens, requireGuest } from './auth/guest-token.js';
import { authRoutes } from './auth/routes.js';
import { requireStaff, staffIdentityOf } from './auth/staff.js';
import { type AppContext, type AppEnv, staffActorOf } from './context.js';
import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { createErrorHandler, notFoundHandler } from './errors.js';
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
import type { EventBus } from './stream/bus.js';
import { streamRoutes } from './stream/routes.js';

export interface AppDeps {
  readonly env: Env;
  readonly db: Db;
  readonly auth: Auth;
  readonly bus: EventBus;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly guestTokens: GuestTokens;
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

  if (deps.zen) {
    app.use('*', identifyForZen(deps, deps.zen));
    deps.zen.addHonoMiddleware(app);
  }

  // Public.
  app.get('/health', (c) => c.json({ status: 'ok' }));

  // Staff auth (Better Auth, allowlisted endpoints only).
  app.route('/auth', authRoutes(auth, clientIp));

  // Staff (2FA-verified).
  app.get('/me', kit.requireStaff, (c) => c.json({ actor: staffActorOf(c) }));
  app.use('/stream', kit.requireStaff);
  app.route('/stream', streamRoutes({ bus, clock, heartbeatMs: deps.heartbeatMs }));
  app.use('/audit/*', kit.requireStaff);
  app.route('/audit', auditRoutes(db));
  // TODO(integration): GET /inbox, POST /decisions, /tickets/:id (+ claim, handover, accept,
  // decline), GET /buildings, GET /buildings/:id → mount with kit.requireStaff.

  // Signed webhooks.
  app.use('/intake/*', kit.requireWebhook);
  // TODO(integration): POST /intake/guest-case, /intake/intent, /intake/external-event.

  // Guests (token scoped to one reservation).
  app.use('/guest/*', kit.requireGuest);
  // TODO(integration): GET /guest/status (+ messages / intents), filtered by guestActorOf(c).

  // TODO(integration): /demo/* (DEMO_MODE only, admin).

  deps.extend?.(app, kit);
  return app;
};
