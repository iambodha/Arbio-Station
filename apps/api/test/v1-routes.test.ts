import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  IDEMPOTENCY_EXEMPTIONS,
  operationById,
  SignInEmailResponseSchema,
  STAFF_SESSION_COOKIE,
  TWO_FACTOR_CHALLENGE_COOKIE,
  TwoFactorVerifiedSchema,
} from '@arbio-station/contracts';
import { type ArbioDataSource, systemClock } from '@arbio-station/tickets';
import type { Express } from 'express';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  createGuestTokens,
  GUEST_TOKEN_AUDIENCE,
  GUEST_TOKEN_ISSUER,
} from '../src/auth/guest-token.js';
import { totp } from '../src/auth/totp.js';
import { loadEnv } from '../src/env.js';
import { requiresIdempotencyKey } from '../src/http/idempotency.js';
import { PASS_THROUGH_SCOPES_FOR } from '../src/v1/authorize.js';
import {
  createTestApp,
  jsonRequest,
  mergeCookies,
  ORIGIN,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from './helpers/app.js';
import { testEnvVars } from './helpers/env.js';

/**
 * The "one API" guard (E-010): every operation of docs/api/openapi.yaml is registered under
 * /v1 with its method + path and answers as that operationId; nothing else lives under /v1.
 * Plus the shared /v1 behaviour of op(): authorize(operation) (audience + scopes, default
 * deny) and the Idempotency-Key requirement, and /v1/auth/* = Better Auth.
 */

type Json = Record<string, unknown>;
const SPEC = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Record<string, Json>> };

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const specOps = Object.entries(SPEC.paths).flatMap(([path, item]) =>
  METHODS.filter((m) => item[m]).map((method) => {
    const operationId = String((item[method] as Json).operationId);
    return {
      method: method.toUpperCase(),
      path,
      routePath: path.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1'),
      operationId,
      operation: operationById(operationId),
    };
  }),
);
/** /v1/auth/* is Better Auth, not a skeleton. */
const betterAuthOps = specOps.filter((o) => o.path.startsWith('/v1/auth/'));
const skeletonOps = specOps.filter((o) => !o.path.startsWith('/v1/auth/'));

/** A syntactically valid sample value per path parameter. */
const SAMPLE: Readonly<Record<string, string>> = {
  adapterId: 'pms.simulator',
  conversationId: 'cnv_01jdq7m3k2a9x8c7v6b5n4m3k2',
  attachmentId: 'att_01jdq7m3k2a9x8c7v6b5n4m3k2',
  caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
  subticketId: 'tsk_01jdq7m3k2a9x8c7v6b5n4m3k2',
  viewId: 'vw_01jdq7m3k2a9x8c7v6b5n4m3k2',
  resolutionId: 'res_01jdq7m3k2a9x8c7v6b5n4m3k2',
  problemId: 'prb_01jdq7m3k2a9x8c7v6b5n4m3k2',
  incidentId: 'inc_01jdq7m3k2a9x8c7v6b5n4m3k2',
  toolId: 'comms.send_guest_message',
  actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
  approvalId: 'apr_01jdq7m3k2a9x8c7v6b5n4m3k2',
  suggestionId: 'sug_01jdq7m3k2a9x8c7v6b5n4m3k2',
  runId: 'run_01jdq7m3k2a9x8c7v6b5n4m3k2',
  sourceId: 'src_01jdq7m3k2a9x8c7v6b5n4m3k2',
  followupId: 'fup_01jdq7m3k2a9x8c7v6b5n4m3k2',
  requestId: 'req_01jdq7m3k2a9x8c7v6b5n4m3k2',
  notificationId: 'ntf_01jdq7m3k2a9x8c7v6b5n4m3k2',
  propertyId: 'bld-0a1b2c3d4e5f',
  unitId: 'unt-a80ad179fd0b',
  reservationId: 'rsv-3eeb36b503f1',
  staffId: 'lena.hartmann',
};

const concrete = (path: string): string =>
  path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    const value = SAMPLE[name];
    if (!value) throw new Error(`no sample for {${name}}`);
    return value;
  });

// ---------------------------------------------------------------------------------------------
// Express' router stack: every route as "METHOD /full/path" (mount paths joined).
// ---------------------------------------------------------------------------------------------

interface StackLayer {
  readonly rawPath?: unknown;
  readonly route?: { readonly path: string; readonly methods: Record<string, boolean> };
  readonly handle?: { readonly stack?: readonly StackLayer[] };
}

const routesOf = (app: Express): string[] => {
  const out: string[] = [];
  const walk = (stack: readonly StackLayer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const [method, on] of Object.entries(layer.route.methods)) {
          if (on && method !== '_all')
            out.push(`${method.toUpperCase()} ${prefix}${layer.route.path}`);
        }
      } else if (layer.handle?.stack) {
        const mount =
          typeof layer.rawPath === 'string' && layer.rawPath !== '/' ? layer.rawPath : '';
        walk(layer.handle.stack, `${prefix}${mount}`);
      }
    }
  };
  walk((app as unknown as { router: { stack: StackLayer[] } }).router.stack, '');
  return out;
};

const SERVICE_HEADER = 'x-test-service';

/**
 * Operations with a real handler (W-routes-a) and what each answers to the smoke request below
 * (sample ids that do not exist, body `{}`): 200 lists/streams, 404 for the unknown resource,
 * 400 validation_failed for the empty body. Pinned so a broken live handler (5xx) fails here;
 * every other operation still answers 501.
 */
const LIVE_STATUS: Readonly<Record<string, 200 | 400 | 404>> = {
  // platform
  getHealth: 200,
  getReadiness: 200,
  getRuntime: 200,
  getOpenApiDocument: 200,
  issueGuestLink: 400,
  getMe: 200,
  getDemoState: 404,
  resetDemo: 404,
  advanceDemo: 404,
  // cases
  listCases: 200,
  getCaseWorkspace: 404,
  getCaseWorkspaceAlias: 404,
  listCaseTimeline: 404,
  streamCaseEvents: 404,
  streamStaffEvents: 200,
  escalateCase: 400,
  cancelCase: 400,
  reopenCase: 400,
  addCaseNote: 400,
  listCaseNotes: 404,
  listSavedViews: 200,
  // correlation
  listCaseProblems: 404,
  listProblems: 200,
  getProblem: 404,
  // verification
  confirmFix: 400,
  listCaseResolutions: 404,
  getResolution: 404,
  // policy
  listApprovals: 200,
  getApproval: 404,
  approveApproval: 404,
  rejectApproval: 400,
  takeOverApproval: 404,
  batchApproveApprovals: 400,
  // agent
  startAgentRun: 400,
  listAgentRuns: 200,
  getAgentRun: 404,
  streamAgentRunEvents: 404,
  cancelAgentRun: 404,
  postCopilotMessage: 400,
  listCopilotMessages: 404,
  streamCopilotEvents: 404,
  // context
  getSource: 404,
  listCaseEvidence: 404,
  listProperties: 200,
  getProperty: 404,
  getPropertyOccupancy: 400,
  getUnit: 404,
  listReservations: 200,
  getReservation: 404,
  // history
  searchHistoricalResolutions: 200,
  searchHistoricalConversations: 200,
  createFeedback: 400,
  listFeedback: 200,
  // conversations attachments
  createAttachment: 400,
  getAttachment: 404,
  // cases & policy lifecycle
  claimCase: 404,
  releaseCase: 404,
  handoverCase: 400,
  acceptHandover: 404,
  declineHandover: 400,
  setCaseAgentMode: 400,
  createSavedView: 400,
  deleteSavedView: 404,
  modifyApproval: 400,
};
const LIVE_OPERATIONS = new Set(Object.keys(LIVE_STATUS));
const PROBLEM_OF_STATUS: Readonly<Record<number, string>> = {
  400: 'validation_failed',
  404: 'not_found',
};

/** Names of the cookies a response sets (cleared ones, Max-Age=0, excluded). */
const setCookieNames = (res: Response): string[] =>
  res.headers
    .getSetCookie()
    .filter((c) => !/;\s*max-age=0/i.test(c))
    .map((c) => c.split('=')[0]?.trim() ?? '');

describe('/v1 = docs/api/openapi.yaml', () => {
  let t: TestApp;
  let staffCookie: string;
  let guestToken: string;
  beforeAll(async () => {
    const env = loadEnv(testEnvVars());
    t = await createTestApp({
      pack: {} as ArbioDataSource,
      // A guest token for any reservation (the routes are skeletons; nothing is looked up).
      guestTokens: createGuestTokens({
        secret: env.guestTokenSecret,
        clock: systemClock,
        checkOutOf: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      }),
      // Stand-in for the intakeHmac v1 verifier (not written yet). The route-set checks below
      // admit every scope; the real role → scope matrix is tested in its own describe.
      authorization: {
        scopesFor: PASS_THROUGH_SCOPES_FOR,
        verifyService: async (req) => (req.headers[SERVICE_HEADER] === 'yes' ? 'test' : null),
      },
    });
    staffCookie = await signInWithTotp(t, await provision(t));
    guestToken = (await t.deps.guestTokens.issue('rsv-3eeb36b503f1')).token;
  });
  afterAll(() => t.close());

  /** The credential each audience accepts. */
  const credentialsFor = (o: (typeof specOps)[number]): Record<string, string> => {
    switch (o.operation.audience) {
      case 'staff':
      case 'participant':
        return { cookie: staffCookie };
      case 'guest':
        return { authorization: `Bearer ${guestToken}` };
      case 'intake':
      case 'service':
        return { [SERVICE_HEADER]: 'yes' };
      case 'public':
        return {};
    }
  };

  const send = (
    o: (typeof specOps)[number],
    headers: Record<string, string>,
    signal?: AbortSignal,
  ) => {
    const init: RequestInit = {
      method: o.method,
      headers: { origin: ORIGIN, ...headers },
      ...(signal ? { signal } : {}),
    };
    if (o.method !== 'GET') {
      init.headers = {
        ...init.headers,
        'content-type': 'application/json',
        'idempotency-key': 'test-key-0001',
      };
      init.body = '{}';
    }
    return t.request(concrete(o.path), init);
  };

  const registeredV1 = (): Set<string> =>
    new Set(routesOf(t.app).filter((r) => r.split(' ')[1]?.startsWith('/v1/')));

  it('the spec is non-trivial', () => {
    expect(specOps.length).toBeGreaterThan(100);
  });

  it('registers every spec operation (method + path)', () => {
    const registered = registeredV1();
    const missing = specOps
      .map((o) => `${o.method} ${o.routePath}`)
      .filter((key) => !registered.has(key));
    expect(missing).toEqual([]);
  });

  it('registers nothing under /v1 that is not in the spec', () => {
    const specKeys = new Set(specOps.map((o) => `${o.method} ${o.routePath}`));
    const extra = [...registeredV1()].filter((key) => !specKeys.has(key));
    expect(extra).toEqual([]);
  });

  it('every operation answers as itself: live ones with their pinned status (never 5xx), the rest 501 problem+json { type: not_implemented, operationId }', async () => {
    const wrong: string[] = [];
    for (const o of skeletonOps) {
      const expected = LIVE_STATUS[o.operationId];
      const executionModule =
        ['tools', 'jobs', 'integrations', 'intake'].includes(o.operation.module) ||
        ((o.operation.module === 'conversations' || o.operation.module === 'guest') &&
          !['createAttachment', 'getAttachment'].includes(o.operationId));
      const abort = new AbortController();
      const res = await send(o, credentialsFor(o), abort.signal);
      const type = res.headers.get('content-type') ?? '';
      if (res.status >= 500 && res.status !== 501) {
        abort.abort();
        wrong.push(`${o.method} ${o.path} → ${res.status} (server error)`);
        continue;
      }
      if (expected !== undefined && type.startsWith('text/event-stream')) {
        abort.abort();
        if (res.status !== expected) wrong.push(`${o.method} ${o.path} → stream ${res.status}`);
        continue;
      }
      const body = (await res.json()) as Json;
      const problem = type.startsWith('application/problem+json');
      const expectedType =
        expected !== undefined
          ? o.operation.demoOnly && expected === 404
            ? 'demo_mode_disabled'
            : PROBLEM_OF_STATUS[expected]
          : undefined;
      const ok =
        expected !== undefined
          ? res.status === expected &&
            (expected === 200
              ? !problem
              : problem &&
                body.type === expectedType &&
                body.operationId === o.operationId &&
                typeof body.requestId === 'string')
          : executionModule
            ? res.status !== 501
            : res.status === 501 &&
              problem &&
              body.type === 'not_implemented' &&
              body.status === 501 &&
              body.operationId === o.operationId &&
              typeof body.requestId === 'string';
      if (!ok) wrong.push(`${o.method} ${o.path} → ${res.status} ${JSON.stringify(body)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('lists only real operations as live', () => {
    const known = new Set(specOps.map((o) => o.operationId));
    expect([...LIVE_OPERATIONS].filter((id) => !known.has(id))).toEqual([]);
  });

  it('denies every non-public operation without a credential (authorize: default deny)', async () => {
    const expected: Readonly<Record<string, string>> = {
      staff: 'unauthenticated',
      participant: 'unauthenticated',
      guest: 'guest_token_invalid',
      intake: 'signature_missing',
      service: 'signature_missing',
    };
    const wrong: string[] = [];
    for (const o of skeletonOps.filter((x) => x.operation.audience !== 'public')) {
      const res = await send(o, {});
      const body = (await res.json()) as Json;
      const ok =
        res.status === 401 &&
        (res.headers.get('content-type') ?? '').startsWith('application/problem+json') &&
        body.type === expected[o.operation.audience] &&
        body.operationId === o.operationId;
      if (!ok) wrong.push(`${o.method} ${o.path} → ${res.status} ${JSON.stringify(body)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a staff session cannot call guest operations and a guest token cannot call staff ones', async () => {
    const staffOp = skeletonOps.find((o) => o.operationId === 'listCases');
    const guestOp = skeletonOps.find((o) => o.operationId === 'getGuestStay');
    if (!staffOp || !guestOp) throw new Error('spec changed');
    const asGuest = await send(staffOp, { authorization: `Bearer ${guestToken}` });
    expect(asGuest.status).toBe(401);
    expect(await asGuest.json()).toMatchObject({ type: 'unauthenticated' });
    const asStaff = await send(guestOp, { cookie: staffCookie });
    expect(asStaff.status).toBe(401);
    expect(await asStaff.json()).toMatchObject({ type: 'guest_token_invalid' });
  });

  it('refuses a guest token without a tenant claim (tenant from the credential, fail closed)', async () => {
    const guestOp = skeletonOps.find((o) => o.operationId === 'getGuestStay');
    if (!guestOp) throw new Error('spec changed');
    const legacy = await new SignJWT({ scope: 'guest' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(GUEST_TOKEN_ISSUER)
      .setAudience(GUEST_TOKEN_AUDIENCE)
      .setSubject('rsv-3eeb36b503f1')
      .setJti(randomUUID())
      .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
      .sign(new TextEncoder().encode(t.deps.env.guestTokenSecret));
    const refused = await send(guestOp, { authorization: `Bearer ${legacy}` });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ type: 'guest_token_invalid' });
    // Without the reservation in evidence storage there is no unique tenant lookup either.
    expect((await send(guestOp, { authorization: `Bearer ${guestToken}` })).status).toBe(401);
  });

  it('requires an Idempotency-Key on mutations (400 problem+json)', async () => {
    const claim = `/v1/cases/${SAMPLE.caseId}/claim`;
    const headers = { origin: ORIGIN, cookie: staffCookie, 'content-type': 'application/json' };
    const missing = await t.request(claim, { method: 'POST', headers, body: '{}' });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      type: 'idempotency_key_required',
      operationId: 'claimCase',
    });
    const malformed = await t.request(claim, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'short' },
      body: '{}',
    });
    expect(malformed.status).toBe(400);
    // GETs need none.
    expect((await t.request('/v1/cases', { headers })).status).toBe(200);
  });

  it('takes the Idempotency-Key requirement from the contract allow-list (IDEMPOTENCY_EXEMPTIONS)', async () => {
    const exempt = specOps
      .filter((o) => o.method !== 'GET' && !requiresIdempotencyKey(o.operation))
      .map((o) => o.operationId);
    expect(new Set(exempt)).toEqual(new Set(IDEMPOTENCY_EXEMPTIONS.keys()));
    for (const o of specOps.filter((x) => x.method === 'GET')) {
      expect(requiresIdempotencyKey(o.operation)).toBe(false);
    }
    // An exempt mutation is never refused for a missing key (no session sent: nothing ends).
    const signOut = await t.request('/v1/auth/sign-out', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(await signOut.text()).not.toContain('idempotency_key_required');
  });

  it('answers unknown /v1 paths with 404 problem+json', async () => {
    const res = await t.request('/v1/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ type: 'not_found', status: 404, title: 'Not found' });
  });

  it('keeps the legacy surface working next to /v1', async () => {
    const health = await t.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', demoMode: false });
    const legacy404 = await t.request('/nope');
    expect(await legacy404.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    const me = await t.request('/me');
    expect(me.status).toBe(401);
    expect(await me.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('lets browsers send the v1 headers (CORS)', async () => {
    const res = await t.request('/v1/cases/cas_01jdq7m3k2a9x8c7v6b5n4m3k2/claim', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'idempotency-key,if-match,content-type',
      },
    });
    const allowed = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    expect(allowed).toContain('idempotency-key');
    expect(allowed).toContain('if-match');
    expect(allowed).toContain('last-event-id');
  });

  it('/v1/auth/* is Better Auth: the allowlisted auth endpoints, problem+json errors, same session', async () => {
    expect(betterAuthOps.map((o) => o.operationId).sort()).toEqual(
      [
        'enableTwoFactor',
        'getAuthSession',
        'getTotpUri',
        'sendVonageStepUp',
        'sendVonageTwoFactor',
        'signInEmail',
        'signOut',
        'verifyTotp',
        'verifyVonageStepUp',
        'verifyVonageTwoFactor',
      ].sort(),
    );
    const account = await provision(t);
    const wrong = await jsonRequest(t, 'POST', '/v1/auth/sign-in/email', {
      email: account.spec.email,
      password: 'wrong-password-123',
    });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('content-type')).toContain('application/problem+json');
    expect(await wrong.json()).toMatchObject({
      type: 'unauthenticated',
      operationId: 'signInEmail',
    });

    const first = await jsonRequest(t, 'POST', '/v1/auth/sign-in/email', {
      email: account.spec.email,
      password: account.password,
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({ twoFactorRedirect: true });
    expect(SignInEmailResponseSchema.safeParse(firstBody).success).toBe(true);
    // twoFactorChallenge security scheme: a challenge cookie, no session yet.
    expect(setCookieNames(first)).toContain(TWO_FACTOR_CHALLENGE_COOKIE);
    expect(setCookieNames(first)).not.toContain(STAFF_SESSION_COOKIE);
    const challenge = mergeCookies('', first);
    // The challenge is not a session: it authorizes nothing but verifyTotp.
    expect((await jsonRequest(t, 'GET', '/v1/cases', undefined, challenge)).status).toBe(401);
    const verify = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/verify-totp',
      { code: totp(account.totpSecret ?? '') },
      challenge,
    );
    expect(verify.status).toBe(200);
    expect(TwoFactorVerifiedSchema.safeParse(await verify.json()).success).toBe(true);
    expect(setCookieNames(verify)).toContain(STAFF_SESSION_COOKIE);
    const cookie = mergeCookies(challenge, verify);
    // The v1 session is the staff session everywhere.
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(200);
    expect((await jsonRequest(t, 'GET', '/v1/cases', undefined, cookie)).status).toBe(200);
    const session = await jsonRequest(t, 'GET', '/v1/auth/get-session', undefined, cookie);
    const body = (await session.json()) as { session: Json };
    expect(body.session.mfaVerified).toBe(true);
    expect(body.session.token).toBeUndefined();

    const notAllowlisted = await jsonRequest(t, 'POST', '/v1/auth/sign-up/email', {}, cookie);
    expect(notAllowlisted.status).toBe(404);
    expect(await notAllowlisted.json()).toMatchObject({ type: 'not_found' });

    const out = await jsonRequest(t, 'POST', '/v1/auth/sign-out', undefined, cookie);
    expect(out.status).toBe(200);
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(401);
  });
});

describe('/v1 authorize(operation): scopes', () => {
  it('denies with 403 insufficient_scope when scopesFor does not grant x-required-scopes', async () => {
    const seen: string[] = [];
    const t = await createTestApp({
      authorization: {
        scopesFor: (principal) => {
          seen.push(principal.kind);
          return ['me:read'];
        },
      },
    });
    try {
      const cookie = await signInWithTotp(t, await provision(t));
      const res = await jsonRequest(t, 'GET', '/v1/cases', undefined, cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        type: 'insufficient_scope',
        detail: 'Missing scope: cases:read',
        operationId: 'listCases',
      });
      // me:read is granted → the caller sees its actor, tenant, scopes and runtime mode.
      const me = await jsonRequest(t, 'GET', '/v1/me', undefined, cookie);
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({
        actor: { kind: 'staff' },
        scopes: ['me:read'],
        runtime: { mode: 'simulation', demo: false },
      });
      expect(seen).toEqual(['staff', 'staff']);
    } finally {
      await t.close();
    }
  });

  it("enforces the policy engine's role → scope matrix by default (policy.scopesFor)", async () => {
    const t = await createTestApp();
    try {
      const member = await signInWithTotp(t, await provision(t));
      const lead = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));
      const open = (cookie: string) =>
        jsonRequest(t, 'POST', '/v1/incidents', {}, cookie, { 'idempotency-key': 'incident-0001' });
      // incidents:write is a lead scope.
      const denied = await open(member);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        type: 'insufficient_scope',
        detail: 'Missing scope: incidents:write',
        operationId: 'openIncident',
      });
      expect((await open(lead)).status).toBe(501);
      // A member reads cases.
      expect((await jsonRequest(t, 'GET', '/v1/cases', undefined, member)).status).toBe(200);
      // learning:manage is a manager scope: even a lead is refused.
      const learning = await jsonRequest(
        t,
        'POST',
        '/v1/learning/suggestions/sug_01jdq7m3k2a9x8c7v6b5n4m3k2/approve',
        {},
        lead,
        { 'idempotency-key': 'learning-0001' },
      );
      expect(learning.status).toBe(403);

      // Lead may issue guest links (the default test token issuer knows no reservations → 404);
      // a property-management member without guest_links:issue gets 403 insufficient_scope.
      const issue = (cookie: string, key: string) =>
        jsonRequest(t, 'POST', '/v1/guest-links', { reservationId: 'rsv-000000000001' }, cookie, {
          'idempotency-key': key,
        });
      expect((await issue(lead, 'guest-link-lead-01')).status).toBe(404);
      const propertyMember = await signInWithTotp(
        t,
        await provision(t, staffSpec({ team: 'property_management_de' })),
      );
      const forbidden = await issue(propertyMember, 'guest-link-prop-member-01');
      expect(forbidden.status).toBe(403);
      expect(await forbidden.json()).toMatchObject({
        type: 'insufficient_scope',
        detail: 'Missing scope: guest_links:issue',
        operationId: 'issueGuestLink',
      });
    } finally {
      await t.close();
    }
  });
});

describe('/v1 platform routes: system, guest-links, demo and loopback origins', () => {
  it('serves health, readiness, runtime, openapi, guest-link 201 and 127.0.0.1:5174 CORS', async () => {
    const env = loadEnv(testEnvVars());
    expect(env.allowedOrigins).toContain('http://127.0.0.1:5173');
    expect(env.allowedOrigins).toContain('http://127.0.0.1:5174');

    const recorded: { reservationId: string; linkId: string }[] = [];
    const t = await createTestApp({
      guestTokens: createGuestTokens({
        secret: env.guestTokenSecret,
        clock: systemClock,
        checkOutOf: (id) =>
          id === 'rsv-3eeb36b503f1' ? new Date(Date.now() + 3 * 86_400_000) : undefined,
      }),
      station: {
        current: () => ({
          recordGuestLink: async (
            _actor: unknown,
            info: { reservationId: string; linkId: string },
          ) => {
            recorded.push(info);
          },
        }),
        demoClock: () => null,
        db: () => t.deps.db,
        canReset: false,
      } as unknown as NonNullable<TestApp['deps']['station']>,
    });
    try {
      const lead = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));

      const health = await t.request('/v1/system/health', {
        headers: { origin: 'http://127.0.0.1:5174' },
      });
      expect(health.status).toBe(200);
      expect(health.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5174');
      expect(await health.json()).toEqual({
        status: 'ok',
        runtimeMode: 'simulation',
        demo: false,
      });

      const ready = await t.request('/v1/system/readiness');
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({ status: 'ready' });

      const runtime = await jsonRequest(t, 'GET', '/v1/system/runtime', undefined, lead);
      expect(runtime.status).toBe(200);
      expect(await runtime.json()).toMatchObject({
        mode: 'simulation',
        demo: false,
        clock: { kind: 'system' },
      });

      const spec = await t.request('/v1/system/openapi');
      expect(spec.status).toBe(200);
      expect(await spec.json()).toMatchObject({ openapi: '3.1.0' });

      const issued = await jsonRequest(
        t,
        'POST',
        '/v1/guest-links',
        { reservationId: 'rsv-3eeb36b503f1' },
        lead,
        { 'idempotency-key': 'issue-link-201-test' },
      );
      expect(issued.status).toBe(201);
      const linkBody = (await issued.json()) as {
        linkId: string;
        token: string;
        expiresAt: string;
      };
      expect(linkBody.token.length).toBeGreaterThan(20);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        reservationId: 'rsv-3eeb36b503f1',
        linkId: linkBody.linkId,
      });
    } finally {
      await t.close();
    }
  });

  it('allows sustained multi-tab guest portal navigation (>100 requests/min) without 429', async () => {
    const t = await createTestApp();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 120; i += 1) {
        const res = await t.request('/v1/guest/stay');
        statuses.push(res.status);
      }
      expect(statuses.every((s) => s === 401)).toBe(true);
    } finally {
      await t.close();
    }
  });
});
