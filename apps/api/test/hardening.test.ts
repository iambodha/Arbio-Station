import { type OperationsSnapshot, SimulatedClock, systemClock } from '@arbio-station/tickets';
import type { Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AppDeps } from '../src/app.js';
import { createGuestTokens } from '../src/auth/guest-token.js';
import { guestActorOf, staffActorOf } from '../src/context.js';
import { ApiErrorBodySchema } from '../src/errors.js';
import { approvedReleaseIn, RELEASE_TOOL_ID } from '../src/guest/backup-code.js';
import { jsonBodyOf, rawBodyOf } from '../src/http/body.js';
import { requestPath } from '../src/http/request.js';
import { SECURITY_HEADERS } from '../src/security/headers.js';
import {
  createMemoryReplayCache,
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
} from '../src/security/hmac.js';
import {
  createTestApp,
  jsonRequest,
  ORIGIN,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from './helpers/app.js';
import { streamedBody } from './helpers/http.js';

const DISALLOWED = 'https://evil.example';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const make = async (overrides: Partial<AppDeps> = {}) => {
  t = await createTestApp(overrides);
  return t;
};

const errorOf = async (res: Response) => ApiErrorBodySchema.parse(await res.json()).error;

describe('security headers', () => {
  it('sets strict headers on every response and no X-Powered-By', async () => {
    const { request } = await make();
    for (const path of ['/health', '/does-not-exist']) {
      const res = await request(path);
      const h = res.headers;
      expect(h.get('content-security-policy')).toContain("default-src 'none'");
      expect(h.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(h.get('x-frame-options')).toBe('DENY');
      expect(h.get('x-content-type-options')).toBe('nosniff');
      expect(h.get('referrer-policy')).toBe('no-referrer');
      expect(h.get('strict-transport-security')).toMatch(/max-age=\d+/);
      expect(h.get('cache-control')).toBe('no-store');
      expect(h.get('x-request-id')).toMatch(/^[A-Za-z0-9-]{8,64}$/);
      expect(h.get('x-powered-by')).toBeNull();
    }
  });

  /** The exact set the custom middleware sent before helmet (pre-helmet CSP: "; " separators). */
  const EXPECTED = {
    'content-security-policy':
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-site',
    'origin-agent-cluster': '?1',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=63072000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-dns-prefetch-control': 'off',
    'x-download-options': 'noopen',
    'x-frame-options': 'DENY',
    'x-permitted-cross-domain-policies': 'none',
    'x-xss-protection': '0',
  };
  const PRE_HELMET_CSP =
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  const directives = (csp: string) =>
    csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean);
  const SECURITY_NAMES = [
    ...Object.keys(EXPECTED),
    'cross-origin-embedder-policy',
    'x-powered-by',
    'content-security-policy-report-only',
  ];

  it('helmet sends exactly the pre-helmet security header set on /health, a /v1 401 and a 404', async () => {
    expect(directives(EXPECTED['content-security-policy'])).toEqual(directives(PRE_HELMET_CSP));
    expect(Object.keys(SECURITY_HEADERS).map((k) => k.toLowerCase())).toEqual(
      Object.keys(EXPECTED),
    );
    expect(Object.values(SECURITY_HEADERS)).toEqual(Object.values(EXPECTED));
    const { request } = await make();
    for (const [path, status] of [
      ['/health', 200],
      ['/v1/system/runtime', 401],
      ['/does-not-exist', 404],
    ] as const) {
      const res = await request(path);
      expect(res.status).toBe(status);
      const security = Object.fromEntries(
        [...res.headers.entries()].filter(([k]) => SECURITY_NAMES.includes(k)),
      );
      expect(security, path).toEqual(EXPECTED);
    }
  });
});

describe('CORS allowlist', () => {
  it('allows listed origins with credentials', async () => {
    const { request } = await make();
    const res = await request('/health', { headers: { origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    const preflight = await request('/auth/sign-in/email', {
      method: 'OPTIONS',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('rejects a disallowed origin (including preflight) with 403 and no CORS headers', async () => {
    const { request } = await make();
    for (const init of [
      { headers: { origin: DISALLOWED } },
      {
        method: 'OPTIONS',
        headers: { origin: DISALLOWED, 'access-control-request-method': 'POST' },
      },
      { headers: { origin: 'null' } },
    ]) {
      const res = await request('/health', init);
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe('ORIGIN_NOT_ALLOWED');
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('requires an Origin on cookie-authenticated state-changing requests (CSRF)', async () => {
    const { request } = await make();
    const res = await request('/auth/sign-out', {
      method: 'POST',
      headers: { cookie: 'arbio.session_token=x' },
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('ORIGIN_NOT_ALLOWED');
  });
});

describe('request size limits', () => {
  const echo = (app: Express) => {
    app.post('/echo', (req, res) => {
      res.json({ size: rawBodyOf(req).length });
    });
  };

  it('returns 413 for an oversized body (with and without Content-Length)', async () => {
    const { request } = await make({
      bodyLimits: { defaultBytes: 1024, authBytes: 256, intakeBytes: 4096 },
      extend: echo,
    });
    const big = 'x'.repeat(2048);
    const streamed = await request('/echo', { method: 'POST', ...streamedBody(big) });
    expect(streamed.status).toBe(413);
    expect((await errorOf(streamed)).code).toBe('PAYLOAD_TOO_LARGE');
    const declared = await request('/echo', {
      method: 'POST',
      body: big,
      headers: { 'content-length': String(big.length) },
    });
    expect(declared.status).toBe(413);
    const fine = await request('/echo', { method: 'POST', body: 'x'.repeat(512) });
    expect(fine.status).toBe(200);
    const auth = await request('/auth/sign-in/email', {
      method: 'POST',
      body: 'x'.repeat(512),
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
    });
    expect(auth.status).toBe(413);
  });
});

describe('typed errors', () => {
  const routes = (app: Express) => {
    app.get('/boom', () => {
      throw new Error('boom: db password=hunter2 for sarah@example.com');
    });
    app.post('/validate', (req, res) => {
      z.object({ amount: z.number().positive(), note: z.string() }).parse(jsonBodyOf(req));
      res.json({ ok: true });
    });
  };

  it('a thrown error becomes 500 INTERNAL_ERROR with no stack or message, logged redacted', async () => {
    const test = await make({ extend: routes });
    const res = await test.request('/boom');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    expect(text).not.toMatch(/boom|hunter2|sarah|at .*\.ts|Error:/);
    const logged = test.logs.find((l) => l.includes('unhandled error')) ?? '';
    expect(logged).toContain('[EMAIL]');
    expect(logged).not.toMatch(/sarah@example\.com|stack/);
  });

  it('validation errors list paths and messages but never the input values', async () => {
    const { request } = await make({ extend: routes });
    const res = await request('/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: -5, note: 42 }),
    });
    expect(res.status).toBe(400);
    const error = await errorOf(res);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.issues?.map((i) => i.path).sort()).toEqual(['amount', 'note']);
    expect(JSON.stringify(error)).not.toContain('-5');
  });

  it('unknown routes answer a typed 404', async () => {
    const { request } = await make();
    const res = await request('/nope');
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: 'NOT_FOUND', message: 'Not found' });
  });
});

describe('local rate limiter', () => {
  it('limits /guest/* per client (429 + Retry-After) before token checks', async () => {
    const { request } = await make({ rateLimits: { guest: { windowMs: 60_000, max: 3 } } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await request('/guest/status')).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  it('keeps separate buckets per client IP when behind a trusted proxy', async () => {
    t = await createTestApp(
      { rateLimits: { guest: { windowMs: 60_000, max: 1 } } },
      { TRUST_PROXY: 'true' },
    );
    const from = (ip: string) =>
      t?.request('/guest/status', { headers: { 'x-forwarded-for': `203.0.113.9, ${ip}` } });
    expect((await from('198.51.100.1'))?.status).toBe(401);
    expect((await from('198.51.100.1'))?.status).toBe(429);
    expect((await from('198.51.100.2'))?.status).toBe(401);
  });

  it('limits /v1/conversations, /intake, /v1/intake and global /v1/* as problem+json while exempting /health', async () => {
    const { request } = await make({
      rateLimits: {
        conversations: { windowMs: 60_000, max: 1 },
        intake: { windowMs: 60_000, max: 1 },
        api: { windowMs: 60_000, max: 4 },
      },
    });
    expect((await request('/v1/conversations/cnv_01jdq7m3k2a9x8c7v6b5n4m3k2')).status).toBe(401);
    const conv429 = await request('/v1/conversations/cnv_01jdq7m3k2a9x8c7v6b5n4m3k2');
    expect(conv429.status).toBe(429);
    expect(conv429.headers.get('content-type')).toContain('application/problem+json');
    expect(conv429.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await conv429.json()).toMatchObject({ type: 'rate_limited', status: 429 });

    expect((await request('/intake/unknown')).status).toBe(401);
    expect((await request('/intake/unknown')).status).toBe(429);

    // Exhaust the global api bucket (4 max total across non-/health routes) and verify /v1 429 + /health exemption.
    expect((await request('/v1/cases')).status).toBe(401);
    expect((await request('/v1/cases')).status).toBe(401);
    const api429 = await request('/v1/cases');
    expect(api429.status).toBe(429);
    expect(api429.headers.get('content-type')).toContain('application/problem+json');
    expect((await request('/health')).status).toBe(200);
  });
});

describe('Aikido Zen wiring', () => {
  it('calls setUser with an opaque id before the Zen middleware runs', async () => {
    const seen: string[] = [];
    let current: string | null = null;
    const test = await make({
      zen: {
        setUser: (u) => {
          current = u.id;
        },
        addExpressMiddleware: (app) => {
          app.use((req, res, next) => {
            seen.push(current ?? 'anonymous');
            if (current?.startsWith('staff:') && requestPath(req) === '/me') {
              res.status(403).type('text').send('You are blocked by Zen.');
              return;
            }
            next();
          });
        },
      },
    });
    await test.request('/health');
    const account = await provision(test);
    const cookie = await signInWithTotp(test, account);
    const blocked = await test.request('/me', { headers: { cookie, origin: ORIGIN } });
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toContain('Zen');
    expect(seen[0]).toBe('anonymous');
    expect(seen.at(-1)).toMatch(/^staff:[A-Za-z0-9]+$/);
    expect(seen.join(' ')).not.toContain(account.spec.email);
  });
});

describe('integration mount points (extend + RouteKit)', () => {
  it('routes added later under /intake, /guest and with kit.requireStaff are guarded', async () => {
    const test = await make({
      extend: (app, kit) => {
        app.post('/intake/guest-case', (_req, res) => {
          res.json({ raw: res.locals.rawBody });
        });
        app.get('/guest/status', (_req, res) => {
          res.json(guestActorOf(res));
        });
        app.get('/inbox', kit.requireStaff, (_req, res) => {
          res.json(staffActorOf(res));
        });
      },
    });
    const body = '{"extractionId":"ext-1"}';
    const unsigned = await test.request('/intake/guest-case', { method: 'POST', body });
    expect(unsigned.status).toBe(401);
    const ts = Math.floor(Date.now() / 1000);
    const signedRes = await test.request('/intake/guest-case', {
      method: 'POST',
      body,
      headers: {
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(test.deps.env.intakeWebhookSecret, ts, body),
      },
    });
    expect(await signedRes.json()).toEqual({ raw: body });
    expect((await test.request('/guest/status')).status).toBe(401);
    expect((await test.request('/inbox')).status).toBe(401);
  });
});

describe('access log', () => {
  it('logs method, path and status as JSON without query strings', async () => {
    const test = await make();
    await test.request('/health?token=super-secret-token');
    const line = test.logs.map((l) => JSON.parse(l)).find((l) => l.msg === 'request');
    expect(line).toMatchObject({ method: 'GET', path: '/health', status: 200 });
    expect(JSON.stringify(test.logs)).not.toContain('super-secret-token');
  });
});

describe('legacy route tenant isolation', () => {
  it('denies foreign-tenant staff and guest credentials on legacy routes while keeping /me accessible', async () => {
    const checkOut = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const test = await make({
      guestTokens: createGuestTokens({
        secret: 'test-guest-secret-0123456789abcdef0123456789',
        clock: systemClock,
        checkOutOf: () => checkOut,
      }),
      extend: (app) => {
        app.get('/guest/status', (_req, res) => {
          res.json(guestActorOf(res));
        });
      },
    });
    const foreignStaff = await signInWithTotp(
      test,
      await provision(
        test,
        staffSpec({ team: 'guest_comm_de_at', role: 'lead', tenantId: 'ten_00000002' }),
      ),
    );
    expect((await jsonRequest(test, 'GET', '/me', undefined, foreignStaff)).status).toBe(200);
    for (const [method, path, body] of [
      ['GET', '/stream', undefined],
      ['GET', '/audit/chain', undefined],
      ['POST', '/guest-links', { reservationId: 'rsv-000000000001' }],
    ] as const) {
      const res = await jsonRequest(test, method, path, body, foreignStaff);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await errorOf(res)).code).toBe('FORBIDDEN');
    }

    const foreignGuestTokens = createGuestTokens({
      secret: 'test-guest-secret-0123456789abcdef0123456789',
      clock: systemClock,
      checkOutOf: () => checkOut,
      tenantId: 'ten_00000002',
    });
    const foreignGuest = await foreignGuestTokens.issue('rsv-000000000001');
    const deniedGuest = await test.request('/guest/status', {
      headers: { authorization: `Bearer ${foreignGuest.token}` },
    });
    expect(deniedGuest.status).toBe(403);
    expect((await errorOf(deniedGuest)).code).toBe('FORBIDDEN');

    const ownGuest = await test.deps.guestTokens.issue('rsv-000000000001');
    const allowedGuest = await test.request('/guest/status', {
      headers: { authorization: `Bearer ${ownGuest.token}` },
    });
    expect(allowedGuest.status).toBe(200);
  });
});

describe('replay cache bounds and terminal backup-code guard', () => {
  it('caps createMemoryReplayCache entries, pruning expired entries first', () => {
    const clock = new SimulatedClock('2026-11-28T10:00:00.000Z');
    const cache = createMemoryReplayCache(clock, 2);
    const t0 = clock.now().getTime();
    expect(cache.checkAndRecord('sig-1', t0 + 1_000)).toBe(false);
    expect(cache.checkAndRecord('sig-2', t0 + 60_000)).toBe(false);
    // Full of unexpired signatures -> rejected.
    expect(cache.checkAndRecord('sig-3', t0 + 60_000)).toBe(true);
    // Once sig-1 expires, pruning frees space for sig-3.
    clock.set(new Date(t0 + 2_000));
    expect(cache.checkAndRecord('sig-3', t0 + 60_000)).toBe(false);
  });

  it('approvedReleaseIn ignores cancelled, resolved and failed cases', () => {
    const makeSnap = (state: string): OperationsSnapshot =>
      ({
        case: {
          id: 'cas_00000001',
          state,
          scope: { reservationIds: ['rsv-000000000001'] },
        },
        actions: [
          {
            id: 'act_00000001',
            toolId: RELEASE_TOOL_ID,
            state: 'authorized',
            approvalId: 'apr_00000001',
            input: { reservationId: 'rsv-000000000001' },
          },
        ],
      }) as unknown as OperationsSnapshot;

    expect(approvedReleaseIn('rsv-000000000001', [makeSnap('investigating')])).toEqual({
      caseId: 'cas_00000001',
      actionId: 'act_00000001',
    });
    for (const terminal of ['cancelled', 'resolved', 'failed']) {
      expect(approvedReleaseIn('rsv-000000000001', [makeSnap(terminal)])).toBeNull();
    }
  });
});
