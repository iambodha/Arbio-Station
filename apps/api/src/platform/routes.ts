import {
  AdvanceDemoRequestSchema,
  buildOpenApiDocument,
  CONTRACTS_VERSION,
  DemoStateSchema,
  EmptyRequestSchema,
  GuestLinkSchema,
  HealthSchema,
  IssueGuestLinkRequestSchema,
  JsonObjectSchema,
  MeSchema,
  ReadinessSchema,
  type RuntimeMode,
  SystemRuntimeSchema,
} from '@arbio-station/contracts';
import {
  type ArbioDataSource,
  DEMO_ENABLED_CONDITIONALS,
  DEMO_SITUATIONS,
  type SimulatedClock,
  situationEvents,
} from '@arbio-station/tickets';
import { eq, sql } from 'drizzle-orm';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { type AuthRoutePath, betterAuthHandler } from '../auth/routes.js';
import { contractOf, route } from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { reservations, tenants } from '../db/evidence-schema.js';
import { ProblemError } from '../errors.js';
import { parseBody } from '../http/index.js';
import { createClientIpResolver } from '../security/client-ip.js';
import { advanceDemo, DEMO_TICK_MINUTES } from '../station/demo.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';

const DEMO_END = new Date('2026-12-31T23:00:00.000Z');
let cachedOpenApiDoc: Record<string, unknown> | null = null;

const demoStateOf = (clock: SimulatedClock, pack?: ArbioDataSource) => {
  const now = clock.now();
  if (!pack || typeof pack.situation !== 'function') {
    return {
      enabled: true as const,
      clock: { now: now.toISOString() },
      played: 0,
      total: 0,
      nextSituation: null,
    };
  }
  const enabled = new Set(DEMO_ENABLED_CONDITIONALS);
  const events = situationEvents(pack, DEMO_SITUATIONS).filter(
    (e) => !e.conditional || enabled.has(e.key),
  );
  const played = events.filter((e) => e.at.getTime() <= now.getTime()).length;
  const next = events.find((e) => e.at.getTime() > now.getTime()) ?? null;
  return {
    enabled: true as const,
    clock: { now: now.toISOString() },
    played,
    total: events.length,
    nextSituation: next
      ? {
          id: next.key.slice(0, 100),
          title: (pack.situation(next.situationId)?.title ?? next.situationId).slice(0, 200),
          at: next.at.toISOString(),
        }
      : null,
  };
};

/**
 * v1 routes of the `platform` module (x-module: platform in docs/api/openapi.yaml).
 * Owner: Integration/platform agent (auth changes need a security review; audit reads delegate to W1). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 *
 * /v1/auth/* is Better Auth (the same six allowlisted endpoints as legacy /auth/*, the same
 * session cookies); errors are problem+json. Every other /v1/auth path is the /v1 404.
 */
export const platformRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const clientIp = deps.clientIp ?? createClientIpResolver(deps.env.trustProxy);
  const auth = (path: AuthRoutePath) => betterAuthHandler(deps.auth, clientIp, path, 'v1');

  let demoRunning: Promise<unknown> = Promise.resolve();
  let demoResets = 0;
  const exclusiveDemo = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = demoRunning.then(fn, fn);
    demoRunning = run.catch(() => undefined);
    return run;
  };

  const runtimeModeOf = async (tenantId: string): Promise<RuntimeMode> => {
    if (deps.env.demoMode) return 'simulation';
    const [tenant] = await deps.db
      .select({ runtimeMode: tenants.runtimeMode })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return tenant?.runtimeMode === 'sandbox' || tenant?.runtimeMode === 'live'
      ? tenant.runtimeMode
      : 'simulation';
  };

  const requireDemo = () => {
    if (!deps.env.demoMode || !deps.station) {
      throw new ProblemError('demo_mode_disabled', 404, 'Demo mode is disabled');
    }
    const clock = deps.station.demoClock();
    if (!clock) {
      throw new ProblemError('demo_mode_disabled', 404, 'Demo clock is not active');
    }
    return { holder: deps.station, clock };
  };

  r.get(
    '/system/health',
    op('getHealth'),
    route(async () =>
      contractOf(HealthSchema, {
        status: 'ok',
        runtimeMode: await runtimeModeOf(ops.systemTenantId),
        demo: deps.env.demoMode,
      }),
    ),
  );

  r.get(
    '/system/readiness',
    op('getReadiness'),
    route(async () => {
      try {
        await deps.db.execute(sql`select 1`);
        await deps.db.execute(sql`select 1 from tenants limit 0`);
      } catch {
        throw new ProblemError('service_unavailable', 503, 'Database is not ready');
      }
      return contractOf(ReadinessSchema, {
        status: 'ready',
        checks: [
          { name: 'database', status: 'pass', detail: null },
          { name: 'migrations', status: 'pass', detail: null },
        ],
      });
    }),
  );

  r.get(
    '/system/runtime',
    op('getRuntime'),
    route(async (_req, res) => {
      const ctx = await ops.context(res);
      const demoClock = deps.station?.demoClock() ?? null;
      return contractOf(SystemRuntimeSchema, {
        mode: await runtimeModeOf(ctx.tenantId),
        demo: deps.env.demoMode,
        clock: {
          kind: demoClock ? 'simulated' : 'system',
          now: (demoClock ?? deps.clock).now().toISOString(),
        },
        version: {
          commit: process.env.GIT_COMMIT_SHA ?? null,
          builtAt: null,
          contractsVersion: CONTRACTS_VERSION,
        },
      });
    }),
  );

  r.get(
    '/system/openapi',
    op('getOpenApiDocument'),
    route(async () => {
      if (!cachedOpenApiDoc) cachedOpenApiDoc = buildOpenApiDocument();
      return contractOf(JsonObjectSchema, cachedOpenApiDoc);
    }),
  );

  r.post('/auth/sign-in/email', op('signInEmail'), auth('/sign-in/email'));
  r.post('/auth/two-factor/verify-totp', op('verifyTotp'), auth('/two-factor/verify-totp'));
  r.post(
    '/auth/two-factor/vonage/send',
    op('sendVonageTwoFactor'),
    auth('/two-factor/vonage/send'),
  );
  r.post(
    '/auth/two-factor/vonage/verify',
    op('verifyVonageTwoFactor'),
    auth('/two-factor/vonage/verify'),
  );
  r.post(
    '/auth/two-factor/vonage/step-up/send',
    op('sendVonageStepUp'),
    auth('/two-factor/vonage/step-up/send'),
  );
  r.post(
    '/auth/two-factor/vonage/step-up/verify',
    op('verifyVonageStepUp'),
    auth('/two-factor/vonage/step-up/verify'),
  );
  r.post('/auth/two-factor/enable', op('enableTwoFactor'), auth('/two-factor/enable'));
  r.post('/auth/two-factor/get-totp-uri', op('getTotpUri'), auth('/two-factor/get-totp-uri'));
  r.get('/auth/get-session', op('getAuthSession'), auth('/get-session'));
  r.post('/auth/sign-out', op('signOut'), auth('/sign-out'));

  r.post(
    '/guest-links',
    op('issueGuestLink'),
    route(async (req, res) => {
      const input = parseBody(req, IssueGuestLinkRequestSchema);
      const principal = res.locals.principal;
      if (principal?.kind !== 'staff')
        throw new Error('issueGuestLink admitted a non-staff caller');
      const [existing] = await deps.db
        .select({ tenantId: reservations.tenantId })
        .from(reservations)
        .where(eq(reservations.id, input.reservationId))
        .limit(1);
      if (existing && existing.tenantId !== principal.tenantId) {
        throw new ProblemError('not_found', 404, 'Unknown reservation');
      }
      const issued = await deps.guestTokens.issue(input.reservationId);
      await deps.station?.current().recordGuestLink(principal.actor, {
        reservationId: issued.reservationId,
        linkId: issued.jti,
        expiresAt: issued.expiresAt,
      });
      deps.logger.info('guest link issued', {
        reservationId: issued.reservationId,
        issuedBy: principal.actor.staffId,
        linkId: issued.jti,
      });
      return contractOf(GuestLinkSchema, {
        linkId: issued.jti,
        token: issued.token,
        expiresAt: issued.expiresAt.toISOString(),
      });
    }, 201),
  );

  r.get(
    '/me',
    op('getMe'),
    route(async (_req, res) => {
      const ctx = await ops.context(res);
      const [tenant] = await deps.db
        .select()
        .from(tenants)
        .where(eq(tenants.id, ctx.tenantId))
        .limit(1);
      return contractOf(MeSchema, {
        actor: ctx.actor,
        tenant: { id: ctx.tenantId, name: tenant?.name ?? 'Arbio' },
        scopes: [...ctx.scopes],
        runtime: {
          mode: deps.env.demoMode
            ? 'simulation'
            : tenant?.runtimeMode === 'sandbox' || tenant?.runtimeMode === 'live'
              ? tenant.runtimeMode
              : 'simulation',
          demo: deps.env.demoMode,
        },
      });
    }),
  );

  r.get('/audit/chain', op('verifyAuditChain'), notImplemented);
  r.get('/audit/events', op('listAuditEvents'), notImplemented);
  r.get('/audit/people/:staffId', op('listAuditEventsByStaff'), notImplemented);

  r.get(
    '/demo/state',
    op('getDemoState'),
    route(async () => {
      const { clock } = requireDemo();
      return contractOf(DemoStateSchema, demoStateOf(clock, deps.pack));
    }),
  );

  r.post(
    '/demo/reset',
    op('resetDemo'),
    route(async (req) => {
      parseBody(req, EmptyRequestSchema);
      const { holder } = requireDemo();
      if (!holder.canReset) {
        throw new ProblemError('conflict', 409, 'This station cannot be reset');
      }
      const station = await exclusiveDemo(() => holder.reset());
      demoResets += 1;
      deps.bus.publish({
        streamId: 'demo',
        seq: demoResets,
        type: 'DemoReset',
        occurredAt: station.clock.now().toISOString(),
      });
      const clock = holder.demoClock();
      if (!clock) throw new ProblemError('demo_mode_disabled', 404, 'Demo clock is not active');
      return contractOf(DemoStateSchema, demoStateOf(clock, deps.pack));
    }),
  );

  r.post(
    '/demo/advance',
    op('advanceDemo'),
    route(async (req) => {
      const input = parseBody(req, AdvanceDemoRequestSchema);
      const { holder } = requireDemo();
      return exclusiveDemo(async () => {
        const clock = holder.demoClock();
        if (!clock) throw new ProblemError('demo_mode_disabled', 404, 'Demo clock is not active');
        const pack = deps.pack;
        if (!pack || typeof pack.situation !== 'function') {
          throw new ProblemError('demo_mode_disabled', 404, 'Demo data pack is unavailable');
        }
        let until: Date;
        if (input.until) {
          until = new Date(input.until);
          if (until.getTime() <= clock.now().getTime()) {
            throw new ProblemError('conflict', 409, 'The demo clock only moves forward');
          }
          if (until.getTime() > DEMO_END.getTime()) {
            throw new ProblemError('validation_failed', 400, 'until is after the end of the demo');
          }
        } else {
          const steps = input.steps ?? 1;
          const enabled = new Set(DEMO_ENABLED_CONDITIONALS);
          const upcoming = situationEvents(pack, DEMO_SITUATIONS).filter(
            (e) => e.at.getTime() > clock.now().getTime() && (!e.conditional || enabled.has(e.key)),
          );
          if (upcoming.length > 0) {
            const picked = upcoming[Math.min(steps, upcoming.length) - 1];
            until = picked
              ? picked.at
              : new Date(clock.now().getTime() + DEMO_TICK_MINUTES * 60_000);
          } else {
            const candidate = new Date(
              Math.min(
                DEMO_END.getTime(),
                clock.now().getTime() + steps * DEMO_TICK_MINUTES * 60_000,
              ),
            );
            if (candidate.getTime() <= clock.now().getTime()) {
              throw new ProblemError('conflict', 409, 'The demo has reached the end');
            }
            until = candidate;
          }
        }
        await advanceDemo(holder.current(), clock, pack, until);
        return contractOf(DemoStateSchema, demoStateOf(clock, pack));
      });
    }),
  );

  return r;
};
