import { randomUUID } from 'node:crypto';
import { type Clock, type PmsAdapter, ReservationIdSchema } from '@arbio-station/tickets';
import { eq } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { auditRoutes } from './audit/routes.js';
import { staffAdminRoutes } from './auth/admin.js';
import type { Auth } from './auth/better-auth.js';
import { enrollmentRoutes } from './auth/enrollment.js';
import { checkInLookupFrom, type GuestTokens, requireGuest } from './auth/guest-token.js';
import { authRoutes } from './auth/routes.js';
import { requireStaff, resolveStaffIdentity, staffIdentityOf } from './auth/staff.js';
import { type BlobStore, createDiskBlobStore } from './blobs/blob-store.js';
import { type AppContext, type AppEnv, staffActorOf } from './context.js';
import type { Db } from './db/client.js';
import { recordIntake } from './db/intake-log.js';
import { getConversation, setTicketChannel } from './db/product.js';
import { user } from './db/schema.js';
import type { Env } from './env.js';
import { ApiError, createErrorHandler, notFoundHandler } from './errors.js';
import type { Logger } from './logging/logger.js';
import { productGuestRoutes } from './product/guest-routes.js';
import { GuestSessionBodySchema, matchReservations, refHash } from './product/guest-session.js';
import { attachmentReadRoutes, conversationIntakeRoutes } from './product/intake-routes.js';
import { ticketNumbers } from './product/numbers.js';
import { productStaffRoutes } from './product/staff-routes.js';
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
import type { StationHolder } from './station/holder.js';
import { intakeRoutes, staffRoutes, unwrap } from './station/routes.js';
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
  /**
   * The tickets core on the event store (intake, inbox, decisions, ticket tree, buildings,
   * guest status). Without it only the infrastructure routes are mounted (auth, audit, stream).
   */
  readonly station?: StationHolder;
  /** The PMS adapter (read-only; arbio_data in v1). */
  readonly pack?: PmsAdapter;
  /** Attachment bytes (default: local disk at ATTACHMENTS_DIR). */
  readonly blobs?: BlobStore;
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
  app.use('/enrollment/*', limit('enrollment'));

  if (deps.zen) {
    app.use('*', identifyForZen(deps, deps.zen));
    deps.zen.addHonoMiddleware(app);
  }

  // Public.
  app.get('/health', (c) => c.json({ status: 'ok' }));

  // Staff auth (Better Auth, allowlisted endpoints only).
  app.route('/auth', authRoutes(auth, clientIp));

  // First-time enrolment (one-time token from `pnpm staff:create`) and the staff CLI.
  app.route('/enrollment', enrollmentRoutes({ db, env, logger, clock, auth }));
  app.route('/admin/staff', staffAdminRoutes({ db, env, logger, clock }));

  // Staff (2FA-verified).
  app.get('/me', kit.requireStaff, async (c) => {
    const actor = staffActorOf(c);
    const [person] = await db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.staffId, actor.staffId));
    return c.json({
      actor: { ...actor, name: person?.name ?? actor.staffId, email: person?.email ?? null },
    });
  });
  app.use('/stream', kit.requireStaff);
  app.route(
    '/stream',
    streamRoutes({
      bus,
      clock,
      heartbeatMs: deps.heartbeatMs,
      stillSignedIn: async (c) =>
        (await resolveStaffIdentity(auth, c.req.raw.headers)).status === 'ok',
    }),
  );
  app.use('/audit/*', kit.requireStaff);
  // Events and read tables live in the station's database (the same one outside demo mode).
  app.route(
    '/audit',
    auditRoutes(() => deps.station?.db() ?? db),
  );
  const station = deps.station;
  const blobs = deps.blobs ?? createDiskBlobStore(env.attachmentsDir);
  if (station) {
    for (const path of [
      '/tickets',
      '/staff/*',
      '/reservations',
      '/guest-links',
      '/guest-links/*',
      '/conversations',
      '/conversations/*',
      '/inbox',
      '/decisions',
      '/queue',
      '/approvals',
      '/tickets/*',
      '/buildings',
      '/buildings/*',
      '/learning',
      '/learning/*',
      '/agent/*',
    ]) {
      app.use(path, kit.requireStaff);
    }
    const product = { env, db, clock, logger, holder: station, blobs };
    app.route('/', productStaffRoutes({ ...product, guestTokens: deps.guestTokens }));
    app.route('/', staffRoutes(station));
    app.route(
      '/attachments',
      attachmentReadRoutes({ ...product, auth, guestTokens: deps.guestTokens }),
    );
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
      // The station's data (pack + occupancy overlay): bookings added at runtime count (bug #11).
      ...(station || deps.pack
        ? {
            checkInOf: (id: string) => {
              const data = station?.current().data ?? deps.pack;
              return data ? checkInLookupFrom(data)(id) : undefined;
            },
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
  if (station) {
    // Voice/chat cases need the guest's yes to "Shall I send this to the Arbio team?".
    app.post('/intake/guest-case', async (c) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(c.get('rawBody')) as unknown;
      } catch {
        throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
      }
      const confirmed =
        typeof parsed === 'object' && parsed !== null && 'guestConfirmed' in parsed
          ? (parsed as { guestConfirmed: unknown }).guestConfirmed
          : false;
      if (confirmed !== true) {
        throw new ApiError(
          422,
          'GUEST_CONFIRMATION_REQUIRED',
          'The guest has not confirmed sending this to the Arbio team (guestConfirmed: true)',
        );
      }
      const result = unwrap(await station.current().intakeGuestCase(parsed));
      if (!result.duplicate && result.ticketId) {
        const conversationId = (parsed as { conversationId?: unknown }).conversationId;
        const conv =
          typeof conversationId === 'string' ? await getConversation(db, conversationId) : null;
        await setTicketChannel(db, result.ticketId, conv?.channel ?? 'voice', clock.now());
      }
      const ticketNumber = result.ticketId
        ? (ticketNumbers(await station.current().tickets()).get(result.ticketId) ?? null)
        : null;
      return c.json({ ...result, ticketNumber }, result.duplicate ? 200 : 202);
    });
    app.route('/intake', intakeRoutes(station));
    app.route(
      '/intake',
      conversationIntakeRoutes({ env, db, clock, logger, holder: station, blobs }),
    );
  }

  // Guest sign-in by booking reference + last name (unauthenticated; registered before the guard).
  // One generic 401 for every miss; rate limited per IP and per reference; only a reference
  // hash is logged, never the name.
  app.post('/guest/sessions', async (c) => {
    const parsed = GuestSessionBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      throw new ApiError(400, 'BAD_REQUEST', 'Booking reference and last name required');
    const { bookingRef, lastName } = parsed.data;
    const ref = refHash(bookingRef);
    // Per reference AND IP (one IP cannot lock the real guest out from elsewhere); per IP over
    // all references: 4x (guests share hotel Wi-Fi). Counted before matching, so no guess is
    // evaluated past the limit.
    const ipRule = { ...limits.guestSession, max: limits.guestSession.max * 4 };
    for (const [key, rule] of [
      [`guest-session:ip:${clientIp(c)}`, ipRule],
      [`guest-session:ref:${ref}:${clientIp(c)}`, limits.guestSession],
    ] as const) {
      const d = limiter.consume(key, rule);
      if (!d.allowed) {
        logger.warn('guest sign-in rate limited', { refHash: ref });
        throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts, try again later', {
          'Retry-After': String(d.retryAfterSeconds),
        });
      }
    }
    // Distributed guessing: failures per reference over every IP. Past the ceiling the
    // reference is closed to everyone (correct attempts too) until the window passes.
    const failKey = `guest-session:ref-fail:${ref}`;
    const closed = limiter.peek(failKey, limits.guestSessionRefFail);
    if (closed.blocked) {
      logger.warn('guest sign-in closed for reference', { refHash: ref });
      throw new ApiError(
        429,
        'RATE_LIMITED',
        'Too many attempts for this booking. Please use the guest link from the Arbio team instead.',
        { 'Retry-After': String(closed.retryAfterSeconds) },
      );
    }
    const data = station?.current().data ?? deps.pack;
    let issued: Awaited<ReturnType<GuestTokens['issue']>> | undefined;
    for (const id of data ? matchReservations(data, bookingRef, lastName) : []) {
      try {
        // Same gate as the voice path: not before the arrival window, short-lived token.
        issued = await deps.guestTokens.issue(id, {
          maxTtlMs: VOICE_GUEST_TOKEN_TTL_MS,
          checkInOf: (rid: string) => (data ? checkInLookupFrom(data)(rid) : undefined),
          notBeforeArrivalMs: VOICE_GUEST_TOKEN_BEFORE_ARRIVAL_MS,
        });
        break;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error; // ended stay: same as no match
      }
    }
    logger.info('guest sign-in attempt', { refHash: ref, success: issued !== undefined });
    if (!issued) limiter.consume(failKey, limits.guestSessionRefFail);
    if (!issued) throw new ApiError(401, 'UNAUTHENTICATED', 'We could not find that booking');
    await recordIntake(deps.station?.db() ?? db, {
      key: `guest-token:${issued.jti}`,
      kind: 'guest_token',
      ticketId: null,
      payload: {
        reservationId: issued.reservationId,
        verification: 'booking_ref_last_name',
        linkId: issued.jti,
        conversationId: null,
        expiresAt: issued.expiresAt.toISOString(),
      },
      receivedAt: clock.now().toISOString(),
    });
    return c.json({ reservationId: issued.reservationId, token: issued.token }, 201);
  });

  // Guests (token scoped to one reservation).
  app.use('/guest/*', kit.requireGuest);
  if (station) {
    app.route('/guest', productGuestRoutes({ env, db, clock, logger, holder: station, blobs }));
  }

  deps.extend?.(app, kit);
  return app;
};
