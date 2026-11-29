import { randomUUID } from 'node:crypto';
import {
  type ArbioDataSource,
  type Clock,
  GUEST_OWNER_TEAM,
  ReservationIdSchema,
} from '@arbio-station/tickets';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { auditRoutes } from './audit/routes.js';
import type { Auth } from './auth/better-auth.js';
import {
  authenticateGuest,
  checkInLookupFrom,
  type GuestTokens,
  requireGuest,
} from './auth/guest-token.js';
import { authRoutes } from './auth/routes.js';
import { requireStaff, requireStaffRole, staffIdentityOf } from './auth/staff.js';
import { PACK_TENANT_ID } from './auth/tenant.js';
import type { OperationsOptions } from './composition/operations.js';
import { staffActorOf } from './context.js';
import type { Db } from './db/client.js';
import { recordIntake } from './db/intake-log.js';
import type { Env } from './env.js';
import { ApiError, createErrorHandler, notFoundHandler } from './errors.js';
import { lenientJsonBodyOf } from './http/body.js';
import { onHeaders } from './http/headers.js';
import { headerOf, requestPath } from './http/request.js';
import type { Logger } from './logging/logger.js';
import { type BodyLimits, DEFAULT_BODY_LIMITS, requestSizeLimit } from './security/body-limit.js';
import { type ClientIpResolver, createClientIpResolver } from './security/client-ip.js';
import { HELMET_OPTIONS, noStore, permissionsPolicy } from './security/headers.js';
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
import type { ScopesFor, ServiceVerifier } from './v1/authorize.js';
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
  readonly maxStreamConnections?: number;
  readonly maxStreamConnectionsPerStaff?: number;
  readonly maxStreamDurationMs?: number;
  readonly clientIp?: ClientIpResolver;
  /**
   * The /v1 authorize(operation) hook (v1/authorize.ts): the role → scope matrix (default:
   * policy.scopesFor via composition/context.ts) and the intakeHmac v1 verifier (none yet:
   * intake ops are refused).
   */
  readonly authorization?: {
    readonly scopesFor?: ScopesFor;
    readonly verifyService?: ServiceVerifier;
  };
  /** Overrides of the /v1 operations composition (composition/operations.ts: tenant, LLM, ports). */
  readonly operations?: OperationsOptions;
  /** Integration mount point: add routes behind the guards (see RouteKit). */
  readonly extend?: (app: Express, kit: RouteKit) => void;
}

/** Guards for routes added at integration. All throw typed ApiErrors. */
export interface RouteKit {
  /** 2FA-verified staff → res.locals.staffActor (use staffActorOf(res)). */
  readonly requireStaff: RequestHandler;
  /** Guest token → res.locals.guestActor (use guestActorOf(res) / assertOwnReservation). */
  readonly requireGuest: RequestHandler;
  /** HMAC-signed webhook → res.locals.rawBody. Already applied to /intake/*. */
  readonly requireWebhook: RequestHandler;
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
  (logger: Logger, clock: Clock): RequestHandler =>
  (req, res, next) => {
    const incoming = headerOf(req, 'x-request-id');
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.locals.requestId = requestId;
    const started = clock.now().getTime();
    const path = requestPath(req);
    onHeaders(res, () => res.setHeader('X-Request-Id', requestId));
    let logged = false;
    const log = () => {
      if (logged) return;
      logged = true;
      logger.info('request', {
        requestId,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: clock.now().getTime() - started,
      });
    };
    res.on('finish', log);
    res.on('close', log);
    next();
  };

/** Tells Zen who is calling (opaque ids only) before its middleware runs. Never throws. */
const identifyForZen =
  (deps: AppDeps, zen: ZenHooks): RequestHandler =>
  async (req, res, next) => {
    try {
      const bearer = /^Bearer (.+)$/.exec(headerOf(req, 'authorization') ?? '')?.[1];
      if (bearer) {
        const claims = await deps.guestTokens.verify(bearer);
        zen.setUser({ id: `guest:${claims.reservationId}` });
      } else {
        const identity = await staffIdentityOf(req, res, deps.auth);
        if (identity.status !== 'none') zen.setUser({ id: `staff:${identity.userId}` });
      }
    } catch {
      // Invalid credentials are rejected by the route guards, not here.
    }
    next();
  };

/**
 * Builds the API (Express 5). Everything is injected (db, auth, bus, clock, env, logger) so
 * tests run in-process against app.listen(0). Middleware order matters and is fixed here:
 * request id/log → security headers (helmet) → no-store → origin allowlist + CORS → body size limit
 * (reads the body once: raw text for HMAC, req.body for Better Auth/Zen) → local rate limits →
 * (Zen identify + Zen) → routes → 404 → error handler.
 */
export const createApp = (deps: AppDeps): Express => {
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
  const legacyTenantId = deps.operations?.systemTenantId ?? PACK_TENANT_ID;
  const requireLegacyStaffTenant: RequestHandler = (_req, res, next) => {
    const staff = res.locals.staff;
    if (staff?.status === 'ok' && staff.tenantId !== legacyTenantId) {
      throw new ApiError(403, 'FORBIDDEN', 'Cross-tenant access denied');
    }
    next();
  };
  const requireLegacyGuest: RequestHandler = async (req, res, next) => {
    const { tenantId } = await authenticateGuest(req, res, deps.guestTokens);
    if (tenantId !== null && tenantId !== legacyTenantId) {
      throw new ApiError(403, 'FORBIDDEN', 'Cross-tenant access denied');
    }
    next();
  };

  const app = express();
  // No framework fingerprint, no automatic ETags (ETag means "case version" in /v1, ADR 0005),
  // paths as strict as the spec (case-sensitive, trailing slash matters).
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('case sensitive routing', true);
  app.set('strict routing', true);

  app.use(requestContext(logger, clock));
  app.use(helmet(HELMET_OPTIONS), permissionsPolicy());
  app.use(noStore());
  app.use(originGuard(env.allowedOrigins));
  app.use(corsPolicy(env.allowedOrigins));
  app.use(requestSizeLimit(deps.bodyLimits ?? DEFAULT_BODY_LIMITS));

  app.use('/auth/sign-in', limit('signIn'));
  app.use('/auth/two-factor', limit('twoFactor'));
  app.use('/auth', limit('auth'));
  app.use('/guest', limit('guest'));
  app.use('/intake/guest-token', limit('guestToken'));
  app.use('/intake', limit('intake'));
  app.use('/v1/auth/sign-in', limit('signIn'));
  app.use('/v1/auth/two-factor', limit('twoFactor'));
  app.use('/v1/auth', limit('auth'));
  app.use('/v1/guest', limit('guest'));
  app.use('/v1/conversations', limit('conversations'));
  app.use('/v1/intake', limit('intake'));
  const apiLimit = limit('api');
  app.use((req, res, next) => (requestPath(req) === '/health' ? next() : apiLimit(req, res, next)));

  if (deps.zen) {
    app.use(identifyForZen(deps, deps.zen));
    deps.zen.addExpressMiddleware(app);
  }

  // Public.
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', demoMode: env.demoMode });
  });

  // Staff auth (Better Auth, allowlisted endpoints only).
  app.use('/auth', authRoutes(auth, clientIp));

  // Staff (2FA-verified).
  app.get('/me', kit.requireStaff, (_req, res) => {
    res.json({ actor: staffActorOf(res) });
  });
  // A guest link for one reservation (sent by Guest Communication). The token is returned once
  // and never logged; it is valid until check-out + 24 h.
  // Only Guest Communication (who talks to guests) or a lead issues links; each is audited on
  // the station stream (GuestLinkIssued: who, for which reservation, link id, expiry).
  app.post('/guest-links', kit.requireStaff, requireLegacyStaffTenant, async (req, res) => {
    const actor = staffActorOf(res);
    if (actor.team !== GUEST_OWNER_TEAM && !actor.roles.includes('lead')) {
      throw new ApiError(403, 'FORBIDDEN', 'Only Guest Communication or a lead issues guest links');
    }
    const body = GuestLinkBodySchema.parse(lenientJsonBodyOf(req));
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
    res.status(201).json({ token: issued.token, expiresAt: issued.expiresAt.toISOString() });
  });
  app.use('/stream', kit.requireStaff, requireLegacyStaffTenant);
  app.use(
    '/stream',
    streamRoutes({
      bus,
      clock,
      requireStaff: kit.requireStaff,
      heartbeatMs: deps.heartbeatMs,
      maxConnections: deps.maxStreamConnections,
      maxConnectionsPerStaff: deps.maxStreamConnectionsPerStaff,
      maxDurationMs: deps.maxStreamDurationMs,
    }),
  );
  app.use('/audit', kit.requireStaff, requireLegacyStaffTenant);
  // Events and read tables live in the station's database (the same one outside demo mode).
  app.use(
    '/audit',
    auditRoutes(() => deps.station?.db() ?? db),
  );
  const station = deps.station;
  if (station) {
    app.use(
      ['/inbox', '/decisions', '/queue', '/approvals', '/tickets', '/buildings', '/learning'],
      kit.requireStaff,
      requireLegacyStaffTenant,
    );
    app.use(staffRoutes(station));
  }

  // Signed webhooks.
  app.use('/intake', kit.requireWebhook);
  // A short-lived guest token for a conversation the voice server verified (INTEGRATION.md §4).
  // Audited as an insert-only intake_log receipt (link id, never the token); never logged.
  app.post('/intake/guest-token', async (_req, res) => {
    const raw = res.locals.rawBody;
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
    res.status(201).json({ token: issued.token, expiresAt: issued.expiresAt.toISOString() });
  });
  if (station) app.use('/intake', intakeRoutes(station));

  // Guests (token scoped to one reservation).
  app.use('/guest', requireLegacyGuest);
  if (station) app.use('/guest', guestRoutes(station));

  // Demo controls: only with DEMO_MODE=true, only for leads (2FA-verified like every staff route).
  if (station && deps.pack && env.demoMode) {
    app.use('/demo', kit.requireStaff, requireLegacyStaffTenant, requireStaffRole('lead'));
    app.use('/demo', demoRoutes(station, deps.pack, bus));
  }

  // The one API (docs/api/openapi.yaml). Every operation is registered; unimplemented ones answer
  // 501 problem+json. Legacy routes above stay until their clients move to /v1.
  app.use('/v1', createV1Router(deps));

  deps.extend?.(app, kit);

  // Last: typed 404 and the error handler (both problem+json under /v1).
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
};
