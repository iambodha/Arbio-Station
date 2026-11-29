import {
  SignInEmailResponseSchema,
  STAFF_SESSION_COOKIE,
  TWO_FACTOR_CHALLENGE_COOKIE,
  TwoFactorVerifiedSchema,
} from '@arbio-station/contracts';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuth } from '../src/auth/better-auth.js';
import { provisionStaffAccounts } from '../src/auth/provision.js';
import { base32Decode, hotp, secretFromOtpauthUri, totp } from '../src/auth/totp.js';
import { session, user } from '../src/db/schema.js';
import {
  createTestApp,
  jsonRequest,
  mergeCookies,
  provision,
  signIn,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from './helpers/app.js';

const wrongCode = (secret: string): string => {
  const good = totp(secret);
  // A code that is not valid in the ±1 step window.
  const candidates = ['000000', '111111', '123456', '999999'];
  const window = [-30_000, 0, 30_000].map((d) => totp(secret, { nowMs: Date.now() + d }));
  return candidates.find((c) => c !== good && !window.includes(c)) ?? '000001';
};

const errorCode = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

const isCleared = (setCookie: string): boolean =>
  /;\s*max-age=0/i.test(setCookie) || /^[^=]+=\s*(;|$)/.test(setCookie);

/** Names of cookies a response sets (cookies it clears with Max-Age=0 are excluded). */
const cookieNames = (res: Response): string[] =>
  res.headers
    .getSetCookie()
    .filter((c) => !isCleared(c))
    .map((c) => c.split('=')[0]?.trim() ?? '');

const clearedCookieNames = (res: Response): string[] =>
  res.headers
    .getSetCookie()
    .filter(isCleared)
    .map((c) => c.split('=')[0]?.trim() ?? '');

const onlyCookie = (jar: string, name: string): string =>
  jar
    .split('; ')
    .filter((c) => c.startsWith(`${name}=`))
    .join('; ');

describe('RFC 6238 helper', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const key = Buffer.from('12345678901234567890');
    expect(hotp(key, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(key, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(key, Math.floor(20000000000 / 30), 8)).toBe('65353130');
    // base32("12345678901234567890")
    expect(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').toString()).toBe(
      '12345678901234567890',
    );
    expect(secretFromOtpauthUri('otpauth://totp/A:b?secret=GEZDGNBV&issuer=A')).toBe('GEZDGNBV');
  });
});

describe('staff auth: mandatory TOTP 2FA', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('a password-only session of an enrolled user gets no session cookie and no staff access', async () => {
    const account = await provision(t);
    const { res, cookie } = await signIn(t, account.spec.email, account.password);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    expect(cookie).not.toMatch(/session_token/);
    const me = await jsonRequest(t, 'GET', '/me', undefined, cookie);
    expect(me.status).toBe(401);
    expect(await errorCode(me)).toBe('UNAUTHENTICATED');
  });

  it('v1 contract: the password step sets only the twoFactorChallenge cookie and verifyTotp accepts it alone', async () => {
    const account = await provision(t);
    const { res, cookie } = await signIn(t, account.spec.email, account.password);
    const body = await res.json();
    expect(SignInEmailResponseSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ twoFactorRedirect: true });
    expect(cookieNames(res)).toContain(TWO_FACTOR_CHALLENGE_COOKIE);
    expect(cookieNames(res)).not.toContain(STAFF_SESSION_COOKIE);
    expect(clearedCookieNames(res)).toContain(STAFF_SESSION_COOKIE);

    // Only the challenge cookie: no session exists yet, and none is needed.
    const challenge = onlyCookie(cookie, TWO_FACTOR_CHALLENGE_COOKIE);
    expect(challenge).not.toBe('');
    const verify = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: totp(account.totpSecret ?? '') },
      challenge,
    );
    expect(verify.status).toBe(200);
    expect(TwoFactorVerifiedSchema.safeParse(await verify.json()).success).toBe(true);
    expect(cookieNames(verify)).toContain(STAFF_SESSION_COOKIE);
    expect(clearedCookieNames(verify)).toContain(TWO_FACTOR_CHALLENGE_COOKIE);
    const verified = mergeCookies(challenge, verify);
    expect(verified).not.toContain(`${TWO_FACTOR_CHALLENGE_COOKIE}=`);
    expect((await jsonRequest(t, 'GET', '/me', undefined, verified)).status).toBe(200);
  });

  it('v1 contract: before enrolment the password step sets a staffSession that verifyTotp accepts', async () => {
    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const { res, cookie } = await signIn(t, account.spec.email, account.password);
    expect(SignInEmailResponseSchema.safeParse(await res.json()).success).toBe(true);
    expect(cookieNames(res)).toContain(STAFF_SESSION_COOKIE);
    expect(cookieNames(res)).not.toContain(TWO_FACTOR_CHALLENGE_COOKIE);
    const preEnrolment = onlyCookie(cookie, STAFF_SESSION_COOKIE);
    const enable = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/enable',
      { password: account.password },
      preEnrolment,
    );
    expect(enable.status).toBe(200);
    const secret = secretFromOtpauthUri(((await enable.json()) as { totpURI: string }).totpURI);
    const verify = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: totp(secret) },
      preEnrolment,
    );
    expect(verify.status).toBe(200);
    expect(TwoFactorVerifiedSchema.safeParse(await verify.json()).success).toBe(true);
    expect(cookieNames(verify)).toContain(STAFF_SESSION_COOKIE);
  });

  it('password + correct TOTP code → 2FA-verified session → staff Actor', async () => {
    const account = await provision(
      t,
      staffSpec({ staffId: 'jonas.albrecht', team: 'property_management_de', role: 'lead' }),
    );
    const cookie = await signInWithTotp(t, account);
    const me = await jsonRequest(t, 'GET', '/me', undefined, cookie);
    expect(me.status).toBe(200);
    const body = (await me.json()) as { actor: Record<string, unknown> };
    expect(body.actor).toMatchObject({
      source: 'staff',
      staffId: 'jonas.albrecht',
      team: 'property_management_de',
      roles: ['lead'],
      mfaVerified: true,
    });
    expect(body.actor.sessionId).toEqual(expect.any(String));
    const [row] = await t.database.db.select().from(session);
    expect(row?.mfaVerified).toBe(true);
  });

  it('a wrong TOTP code fails and does not create a session', async () => {
    const account = await provision(t);
    const first = await signIn(t, account.spec.email, account.password);
    const res = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: wrongCode(account.totpSecret ?? '') },
      first.cookie,
    );
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe('INVALID_CODE');
    expect(await t.database.db.select().from(session)).toHaveLength(0);
  });

  it('until TOTP is enrolled only the 2FA setup/verify routes work', async () => {
    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const { res, cookie } = await signIn(t, account.spec.email, account.password);
    expect(res.status).toBe(200);
    expect(cookie).toMatch(/session_token/);

    for (const path of ['/me', '/audit/chain', '/stream']) {
      const denied = await jsonRequest(t, 'GET', path, undefined, cookie);
      expect(denied.status).toBe(403);
      expect(await errorCode(denied)).toBe('MFA_SETUP_REQUIRED');
    }

    const enable = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/enable',
      { password: account.password },
      cookie,
    );
    expect(enable.status).toBe(200);
    const { totpURI } = (await enable.json()) as { totpURI: string };
    const secret = secretFromOtpauthUri(totpURI);

    const bad = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: wrongCode(secret) },
      cookie,
    );
    expect(bad.status).toBe(401);
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(403);

    const verify = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: totp(secret) },
      cookie,
    );
    expect(verify.status).toBe(200);
    const verified = mergeCookies(cookie, verify);
    expect((await jsonRequest(t, 'GET', '/me', undefined, verified)).status).toBe(200);
    // The pre-enrolment session was replaced, not upgraded.
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(401);
  });

  it('another session opened before enrolment stays locked out (MFA_REQUIRED)', async () => {
    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const deviceA = await signIn(t, account.spec.email, account.password);
    const deviceB = await signIn(t, account.spec.email, account.password);
    const enable = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/enable',
      { password: account.password },
      deviceA.cookie,
    );
    const secret = secretFromOtpauthUri(((await enable.json()) as { totpURI: string }).totpURI);
    await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: totp(secret) },
      deviceA.cookie,
    );
    const res = await jsonRequest(t, 'GET', '/me', undefined, deviceB.cookie);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('MFA_REQUIRED');
  });

  it('refuses trusted devices (they would skip TOTP on the next sign-in)', async () => {
    const account = await provision(t);
    const first = await signIn(t, account.spec.email, account.password);
    const res = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/verify-totp',
      { code: totp(account.totpSecret ?? ''), trustDevice: true },
      first.cookie,
    );
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('TRUST_DEVICE_DISABLED');
  });

  it('never echoes session tokens in JSON bodies', async () => {
    const account = await provision(t);
    const cookie = await signInWithTotp(t, account);
    const res = await jsonRequest(t, 'GET', '/auth/get-session', undefined, cookie);
    const body = (await res.json()) as {
      session: Record<string, unknown>;
      user: Record<string, unknown>;
    };
    expect(body.session.mfaVerified).toBe(true);
    expect(body.session.token).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(
      cookie.split('session_token=')[1]?.split(';')[0] ?? 'x',
    );
  });

  it('sets httpOnly + SameSite=Strict cookies', async () => {
    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const { res } = await signIn(t, account.spec.email, account.password);
    const sessionCookie = res.headers.getSetCookie().find((c) => c.includes('session_token'));
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Strict/i);
    expect(sessionCookie).not.toMatch(/;\s*Secure/i);
  });

  it('only allowlisted auth endpoints are routed (no sign-up, update-user, 2FA disable)', async () => {
    const account = await provision(t);
    const cookie = await signInWithTotp(t, account);
    for (const path of [
      '/auth/sign-up/email',
      '/auth/update-user',
      '/auth/two-factor/disable',
      '/auth/two-factor/verify-backup-code',
      '/auth/two-factor/send-otp',
      '/auth/change-email',
    ]) {
      const res = await jsonRequest(
        t,
        'POST',
        path,
        {
          email: 'x@arbio-demo.test',
          password: 'p'.repeat(12),
          name: 'x',
          team: 'finops',
          role: 'lead',
        },
        cookie,
      );
      expect(res.status, path).toBe(404);
    }
  });

  it('team, role, senior and staffId cannot be set through sign-up input', async () => {
    const signUpAuth = createAuth({
      db: t.deps.db,
      env: t.deps.env,
      logger: t.deps.logger,
      allowSignUp: true,
    });
    const attempt = signUpAuth.api.signUpEmail({
      body: {
        email: 'mallory@arbio-demo.test',
        password: 'correct-horse-battery',
        name: 'Mallory',
        // @ts-expect-error input: false fields are not part of the sign-up input type
        team: 'finops',
        role: 'lead',
        senior: true,
        staffId: 'nadia.rossi',
      },
    });
    await expect(attempt).rejects.toThrow(/not allowed to be set/);
    const quiet = await signUpAuth.api.signUpEmail({
      body: {
        email: 'mallory@arbio-demo.test',
        password: 'correct-horse-battery',
        name: 'Mallory',
      },
    });
    expect(quiet.user.email).toBe('mallory@arbio-demo.test');
    const [row] = await t.database.db
      .select()
      .from(user)
      .where(eq(user.email, 'mallory@arbio-demo.test'));
    expect(row).toMatchObject({ team: null, role: 'member', senior: false, staffId: null });
  });

  it('a 2FA-verified account without a team / staffId is not staff (NOT_STAFF)', async () => {
    const account = await provision(t);
    await t.database.db.update(user).set({ team: null }).where(eq(user.email, account.spec.email));
    const cookie = await signInWithTotp(t, account);
    const res = await jsonRequest(t, 'GET', '/me', undefined, cookie);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('NOT_STAFF');
  });

  it('a staff record without a tenant is not staff (fail closed: NOT_STAFF, /v1 refused)', async () => {
    const account = await provision(t);
    await t.database.db
      .update(user)
      .set({ tenantId: null })
      .where(eq(user.email, account.spec.email));
    const cookie = await signInWithTotp(t, account);
    const res = await jsonRequest(t, 'GET', '/me', undefined, cookie);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('NOT_STAFF');
    expect((await jsonRequest(t, 'GET', '/v1/cases', undefined, cookie)).status).toBe(403);
  });

  it('maps lead + senior flags to Actor roles', async () => {
    const [account] = await provisionStaffAccounts(
      { db: t.deps.db, env: t.deps.env, logger: t.deps.logger },
      [
        staffSpec({
          staffId: 'senior.manager',
          team: 'guest_experience',
          role: 'lead',
          senior: true,
        }),
      ],
    );
    if (!account) throw new Error('no account');
    const cookie = await signInWithTotp(t, account);
    const me = (await (await jsonRequest(t, 'GET', '/me', undefined, cookie)).json()) as {
      actor: { roles: string[] };
    };
    expect(me.actor.roles).toEqual(['lead', 'senior']);
  });

  it('rate-limits login attempts per client (429 + Retry-After)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const { res } = await signIn(t, 'nobody@arbio-demo.test', 'wrong-password-123');
      statuses.push(res.status);
      if (res.status === 429) {
        expect(res.headers.get('retry-after')).toMatch(/^\d+$/);
        expect(await errorCode(res)).toBe('RATE_LIMITED');
      }
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });

  it('sign-out ends the session', async () => {
    const account = await provision(t);
    const cookie = await signInWithTotp(t, account);
    const out = await jsonRequest(t, 'POST', '/auth/sign-out', undefined, cookie);
    expect(out.status).toBe(200);
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(401);
  });

  it('session refresh keeps the MFA flag; nothing can flip it on an existing session', async () => {
    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const { cookie } = await signIn(t, account.spec.email, account.password);
    const [row] = await t.database.db.select().from(session);
    if (!row) throw new Error('no session');

    // Better Auth's own update path refuses to touch mfaVerified (database hook).
    const ctx = await t.deps.auth.$context;
    expect(await ctx.internalAdapter.updateSession(row.token, { mfaVerified: true })).toBeNull();
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(403);

    // A due refresh (expiresAt close) extends the session and keeps mfaVerified as it was.
    const soon = new Date(Date.now() + 30 * 60_000);
    await t.database.db.update(session).set({ expiresAt: soon }).where(eq(session.id, row.id));
    expect((await jsonRequest(t, 'GET', '/me', undefined, cookie)).status).toBe(403);
    const [after] = await t.database.db.select().from(session).where(eq(session.id, row.id));
    expect(after?.expiresAt.getTime()).toBeGreaterThan(soon.getTime());
    expect(after?.mfaVerified).toBe(false);
  });
});

describe('staff cookies in production', () => {
  it('are Secure, httpOnly, SameSite=Strict with the __Secure- prefix', async () => {
    const t = await createTestApp(
      {},
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://unused@localhost/unused',
        BETTER_AUTH_URL: 'https://api.arbio.example',
        ALLOWED_ORIGINS: 'https://staff.arbio.example',
      },
    );
    try {
      const account = await provision(t, staffSpec(), { enrollTotp: false });
      const res = await t.request('/auth/sign-in/email', {
        method: 'POST',
        headers: { origin: 'https://staff.arbio.example', 'content-type': 'application/json' },
        body: JSON.stringify({ email: account.spec.email, password: account.password }),
      });
      expect(res.status).toBe(200);
      const sessionCookie = res.headers.getSetCookie().find((c) => c.includes('session_token'));
      expect(sessionCookie).toMatch(/^__Secure-arbio\.session_token=/);
      expect(sessionCookie).toMatch(/;\s*Secure/i);
      expect(sessionCookie).toMatch(/HttpOnly/i);
      expect(sessionCookie).toMatch(/SameSite=Strict/i);

      const enrolled = await provision(t, staffSpec());
      const challenge = await t.request('/auth/sign-in/email', {
        method: 'POST',
        headers: { origin: 'https://staff.arbio.example', 'content-type': 'application/json' },
        body: JSON.stringify({ email: enrolled.spec.email, password: enrolled.password }),
      });
      expect(challenge.status).toBe(200);
      expect(cookieNames(challenge)).toContain(`__Secure-${TWO_FACTOR_CHALLENGE_COOKIE}`);
      expect(cookieNames(challenge)).not.toContain(`__Secure-${STAFF_SESSION_COOKIE}`);
    } finally {
      await t.close();
    }
  });
});
