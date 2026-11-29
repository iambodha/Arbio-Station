import { generateKeyPairSync } from 'node:crypto';
import {
  SignInEmailResponseSchema,
  STAFF_SESSION_COOKIE,
  TWO_FACTOR_CHALLENGE_COOKIE,
  TwoFactorVerifiedSchema,
  VonageChallengeSentSchema,
  VonageStepUpVerifiedSchema,
} from '@arbio-station/contracts';
import type { Clock } from '@arbio-station/tickets';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { totp } from '../src/auth/totp.js';
import {
  createVonageVerifyClient,
  loadVonagePrivateKey,
  maskEmail,
  normalizePemPrivateKey,
  resolveVonageRecipientEmail,
  type VonageCheckOutcome,
  type VonageSendInput,
  type VonageVerifyClient,
  VonageVerifyError,
  verifyStepUpGrant,
} from '../src/auth/vonage-verify.js';
import { session, twoFactor, user, verification } from '../src/db/schema.js';
import { EnvError, loadEnv } from '../src/env.js';
import {
  createTestApp,
  jsonRequest,
  mergeCookies,
  provision,
  signIn,
  staffSpec,
  type TestApp,
} from './helpers/app.js';
import { testEnvVars } from './helpers/env.js';

const { privateKey: TEST_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const VONAGE_ENABLED_ENV = {
  VONAGE_2FA_ENABLED: 'true',
  VONAGE_APPLICATION_ID: '00000000-0000-4000-8000-000000000001',
  VONAGE_PRIVATE_KEY: TEST_PEM,
  VONAGE_2FA_TO_EMAIL: 'security.test@arbio-mail.org',
};

interface FakeVonageState {
  readonly sent: Array<VonageSendInput & { readonly requestId: string; readonly code: string }>;
  readonly cancelled: string[];
  nextCheckOverride: VonageCheckOutcome | Error | null;
  nextSendError: Error | null;
}

const createFakeVonage = (): { client: VonageVerifyClient; state: FakeVonageState } => {
  let seq = 0;
  const active = new Map<string, string>();
  const state: FakeVonageState = {
    sent: [],
    cancelled: [],
    nextCheckOverride: null,
    nextSendError: null,
  };
  const client: VonageVerifyClient = {
    sendEmailOtp: async (input) => {
      if (state.nextSendError) {
        const err = state.nextSendError;
        state.nextSendError = null;
        throw err;
      }
      seq += 1;
      const requestId = `req_vonage_0000000${seq}`;
      const code = String(100_000 + seq).slice(0, 6);
      active.set(requestId, code);
      state.sent.push({ ...input, requestId, code });
      return { requestId };
    },
    checkCode: async (requestId, code) => {
      if (state.nextCheckOverride) {
        const over = state.nextCheckOverride;
        state.nextCheckOverride = null;
        if (over instanceof Error) throw over;
        return over;
      }
      const expected = active.get(requestId);
      if (!expected) return { status: 'expired_or_max_attempts' };
      if (expected === code) {
        active.delete(requestId);
        return { status: 'verified' };
      }
      return { status: 'invalid_code' };
    },
    cancel: async (requestId) => {
      state.cancelled.push(requestId);
      return active.delete(requestId);
    },
  };
  return { client, state };
};

const createMutableClock = (startMs = Date.now()): Clock & { advanceMs(ms: number): void } => {
  let currentMs = startMs;
  return {
    now: () => new Date(currentMs),
    advanceMs: (ms: number) => {
      currentMs += ms;
    },
  };
};

const mustAt = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`expected item at index ${index}`);
  return item;
};

const errorCode = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe('Vonage Verify v2 unit & config hardening', () => {
  it('validates VONAGE_2FA_ENABLED fail-fast rules and blocks VONAGE_2FA_TO_EMAIL in production', () => {
    expect(() =>
      loadEnv({
        ...testEnvVars(),
        VONAGE_2FA_ENABLED: 'true',
      }),
    ).toThrow(EnvError);

    expect(() =>
      loadEnv({
        ...testEnvVars(),
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://unused@localhost/unused',
        BETTER_AUTH_URL: 'https://api.arbio.example',
        ALLOWED_ORIGINS: 'https://staff.arbio.example',
        VONAGE_2FA_TO_EMAIL: 'override@arbio.example',
      }),
    ).toThrow(/VONAGE_2FA_TO_EMAIL/);

    const ok = loadEnv({ ...testEnvVars(), ...VONAGE_ENABLED_ENV });
    expect(ok.vonage2faEnabled).toBe(true);
    expect(ok.vonageVerifyBrand).toBe('Arbio Station');
  });

  it('validates PEM keys, masks emails, and rejects reserved .test domains without override', () => {
    expect(normalizePemPrivateKey('not-a-key')).toBeNull();
    expect(normalizePemPrivateKey(TEST_PEM.replace(/\n/g, '\\n'))).toContain('BEGIN PRIVATE KEY');
    expect(() =>
      loadVonagePrivateKey({ vonagePrivateKey: null, vonagePrivateKeyPath: '/etc/passwd' }),
    ).toThrow(VonageVerifyError);
    expect(() =>
      loadVonagePrivateKey({ vonagePrivateKey: null, vonagePrivateKeyPath: 'bad\0.key' }),
    ).toThrow(VonageVerifyError);
    expect(maskEmail('lena.hartmann@arbio.com')).toBe('l***n@a***o.com');

    const envNoOverride = loadEnv({
      ...testEnvVars(),
      VONAGE_2FA_ENABLED: 'true',
      VONAGE_APPLICATION_ID: '00000000-0000-4000-8000-000000000001',
      VONAGE_PRIVATE_KEY: TEST_PEM,
    });
    expect(() => resolveVonageRecipientEmail('lena@arbio-demo.test', envNoOverride)).toThrow(
      VonageVerifyError,
    );
    expect(resolveVonageRecipientEmail('lena@arbio.com', envNoOverride)).toBe('lena@arbio.com');
  });

  it('maps Verify v2 SDK status codes and enforces upstream timeouts without leaking secrets', async () => {
    const client = createVonageVerifyClient({
      applicationId: '00000000-0000-4000-8000-000000000001',
      privateKey: TEST_PEM,
      sendTimeoutMs: 40,
      checkTimeoutMs: 40,
      cancelTimeoutMs: 40,
      createSdk: () => ({
        newRequest: async (params) => {
          if (params.workflow[0]?.to === 'timeout@arbio.com') return new Promise(() => {});
          if (params.workflow[0]?.to === 'reject@arbio.com') {
            throw Object.assign(new Error('Non whitelisted user@secret.com'), { status: 422 });
          }
          return { requestId: 'req_sdk_12345678' };
        },
        checkCode: async (_id, code) => {
          if (code === '111111') return 'completed';
          if (code === '222222') throw Object.assign(new Error('wrong'), { status: 400 });
          if (code === '333333') throw Object.assign(new Error('gone'), { status: 410 });
          if (code === '444444') throw Object.assign(new Error('conflict'), { status: 409 });
          if (code === '555555') throw Object.assign(new Error('rate'), { status: 429 });
          return new Promise<string>(() => {});
        },
        cancel: async (id) => (id === 'req_hang_12345678' ? new Promise(() => {}) : true),
      }),
    });

    expect(await client.sendEmailOtp({ toEmail: 'ops@arbio.com', brand: 'Arbio Station' })).toEqual(
      { requestId: 'req_sdk_12345678' },
    );
    await expect(
      client.sendEmailOtp({ toEmail: 'timeout@arbio.com', brand: 'Arbio Station' }),
    ).rejects.toMatchObject({ code: 'VONAGE_UNAVAILABLE', status: 503 });
    await expect(
      client.sendEmailOtp({ toEmail: 'reject@arbio.com', brand: 'Arbio Station' }),
    ).rejects.toMatchObject({
      code: 'VONAGE_REJECTED',
      status: 422,
      message: expect.stringContaining('[EMAIL]'),
    });
    expect(await client.checkCode('req_sdk_12345678', '111111')).toEqual({ status: 'verified' });
    expect(await client.checkCode('req_sdk_12345678', '222222')).toEqual({
      status: 'invalid_code',
    });
    expect(await client.checkCode('req_sdk_12345678', '333333')).toEqual({
      status: 'expired_or_max_attempts',
    });
    expect(await client.checkCode('req_sdk_12345678', '444444')).toEqual({ status: 'conflict' });
    expect(await client.checkCode('req_sdk_12345678', '555555')).toEqual({
      status: 'rate_limited',
    });
    await expect(client.checkCode('req_sdk_12345678', '999999')).rejects.toMatchObject({
      code: 'VONAGE_UNAVAILABLE',
      status: 503,
    });
    expect(await client.cancel('req_hang_12345678')).toBe(false);
  });
});

describe('Vonage 2FA integration: feature flag, security gates & step-up', () => {
  let openApp: TestApp | null = null;
  afterEach(async () => {
    if (openApp) {
      await openApp.close();
      openApp = null;
    }
  });

  it('when VONAGE_2FA_ENABLED=false (default), keeps local TOTP and fails closed on all Vonage routes', async () => {
    const fake = createFakeVonage();
    const t = await createTestApp({}, {}, { vonageVerify: fake.client });
    openApp = t;

    const account = await provision(t);
    const { res, cookie } = await signIn(t, account.spec.email, account.password);
    expect(await res.json()).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });

    for (const path of [
      '/auth/two-factor/vonage/send',
      '/auth/two-factor/vonage/verify',
      '/auth/two-factor/vonage/step-up/send',
      '/auth/two-factor/vonage/step-up/verify',
    ]) {
      const denied = await jsonRequest(t, 'POST', path, { code: '123456' }, cookie);
      expect(denied.status, path).toBe(403);
      expect(await errorCode(denied)).toBe('VONAGE_2FA_DISABLED');
    }

    const v1Denied = await jsonRequest(t, 'POST', '/v1/auth/two-factor/vonage/send', {}, cookie);
    expect(v1Denied.status).toBe(403);
    expect(await v1Denied.json()).toMatchObject({
      type: 'forbidden',
      operationId: 'sendVonageTwoFactor',
    });
    expect(fake.state.sent).toHaveLength(0);
  });

  it('completes the full Trigger → Vonage Delivery → Vonage Verification → MFA Session flow with zero PIN storage', async () => {
    const fake = createFakeVonage();
    const t = await createTestApp({}, VONAGE_ENABLED_ENV, { vonageVerify: fake.client });
    openApp = t;

    const account = await provision(t, staffSpec({ staffId: 'lena.hartmann', role: 'lead' }));

    // 1. Trigger: password sign-in advertises vonage_email first and sets only the challenge cookie.
    const first = await signIn(t, account.spec.email, account.password);
    expect(first.res.status).toBe(200);
    const signInBody = await first.res.json();
    expect(SignInEmailResponseSchema.safeParse(signInBody).success).toBe(true);
    expect(signInBody).toEqual({
      twoFactorRedirect: true,
      twoFactorMethods: ['vonage_email', 'totp'],
      preferredTwoFactorMethod: 'vonage_email',
    });
    expect(first.cookie).toContain(`${TWO_FACTOR_CHALLENGE_COOKIE}=`);
    expect(first.cookie).not.toContain(`${STAFF_SESSION_COOKIE}=`);
    expect((await jsonRequest(t, 'GET', '/me', undefined, first.cookie)).status).toBe(401);

    // 2. Delivery: dispatches 6-digit OTP via Vonage Verify v2 Email channel.
    const sendRes = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/send',
      {},
      first.cookie,
    );
    expect(sendRes.status).toBe(200);
    const sendBody = await sendRes.json();
    expect(VonageChallengeSentSchema.safeParse(sendBody).success).toBe(true);
    expect(sendBody).toMatchObject({
      sent: true,
      channel: 'email',
      maskedTo: 's***t@a***l.org',
      expiresInSeconds: 300,
      resendAfterSeconds: 60,
      remainingSends: 2,
    });
    expect(fake.state.sent).toHaveLength(1);
    const dispatched = mustAt(fake.state.sent, 0);
    expect(dispatched.toEmail).toBe('security.test@arbio-mail.org');

    // Verify zero PIN storage in database and logs, and request_id is never echoed to browser.
    const dbRows = await t.database.db.select().from(verification);
    expect(JSON.stringify(dbRows)).not.toContain(dispatched.code);
    expect(JSON.stringify(sendBody)).not.toContain(dispatched.requestId);
    expect(t.logs.join('\n')).not.toContain(dispatched.code);
    expect(t.logs.join('\n')).not.toContain('security.test@arbio-mail.org');

    // 3. Verification: checks PIN against Vonage Verify v2, consumes challenge, issues MFA session.
    const verifyRes = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/verify',
      { code: dispatched.code },
      first.cookie,
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = await verifyRes.json();
    expect(TwoFactorVerifiedSchema.safeParse(verifyBody).success).toBe(true);
    expect((verifyBody as Record<string, unknown>).token).toBeUndefined();

    const authedCookie = mergeCookies(first.cookie, verifyRes);
    expect(authedCookie).toContain(`${STAFF_SESSION_COOKIE}=`);
    expect(authedCookie).not.toContain(`${TWO_FACTOR_CHALLENGE_COOKIE}=`);

    // Single-use challenge: replaying the old challenge cookie fails.
    const replay = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/verify',
      { code: dispatched.code },
      first.cookie,
    );
    expect(replay.status).toBe(401);

    // 4. Result: staff session is mfaVerified = true and admitted to /me and /v1/cases.
    const me = await jsonRequest(t, 'GET', '/me', undefined, authedCookie);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      actor: { staffId: 'lena.hartmann', mfaVerified: true },
    });
    expect((await jsonRequest(t, 'GET', '/v1/cases', undefined, authedCookie)).status).toBe(200);

    const sessionRes = await jsonRequest(t, 'GET', '/auth/get-session', undefined, authedCookie);
    expect(await sessionRes.json()).toMatchObject({
      vonage2faEnabled: true,
      session: { mfaVerified: true },
    });
    const [storedSession] = await t.database.db.select().from(session);
    expect(storedSession?.mfaVerified).toBe(true);
  });

  it('protects even non-TOTP-enrolled staff accounts with Vonage Email 2FA when enabled', async () => {
    const fake = createFakeVonage();
    const t = await createTestApp({}, VONAGE_ENABLED_ENV, { vonageVerify: fake.client });
    openApp = t;

    const account = await provision(t, staffSpec(), { enrollTotp: false });
    const first = await signIn(t, account.spec.email, account.password);
    expect(await first.res.json()).toEqual({
      twoFactorRedirect: true,
      twoFactorMethods: ['vonage_email'],
      preferredTwoFactorMethod: 'vonage_email',
    });
    expect(first.cookie).not.toContain(`${STAFF_SESSION_COOKIE}=`);

    await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    const verify = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: mustAt(fake.state.sent, 0).code },
      first.cookie,
    );
    expect(verify.status).toBe(200);
    const authed = mergeCookies(first.cookie, verify);
    expect((await jsonRequest(t, 'GET', '/me', undefined, authed)).status).toBe(200);
  });

  it('enforces resend cooldown, cancels superseded Vonage request_id, and caps sends per challenge', async () => {
    const fake = createFakeVonage();
    const clock = createMutableClock();
    const t = await createTestApp({ clock }, VONAGE_ENABLED_ENV, { vonageVerify: fake.client });
    openApp = t;

    const account = await provision(t);
    const first = await signIn(t, account.spec.email, account.password);

    const send1 = await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    expect(send1.status).toBe(200);
    const firstRequestId = mustAt(fake.state.sent, 0).requestId;
    const firstCode = mustAt(fake.state.sent, 0).code;

    // Cooldown enforced before 60s.
    clock.advanceMs(15_000);
    const early = await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    expect(early.status).toBe(429);
    expect(await errorCode(early)).toBe('OTP_RESEND_COOLDOWN');

    // Past 60s: cancels firstRequestId and dispatches second.
    clock.advanceMs(50_000);
    const send2 = await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    expect(send2.status).toBe(200);
    expect(fake.state.cancelled).toContain(firstRequestId);

    // Old code from first email no longer works.
    const oldTry = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: firstCode },
      first.cookie,
    );
    expect(oldTry.status).toBe(401);

    // 3rd send succeeds (remainingSends = 0), 4th send invalidates the challenge.
    clock.advanceMs(65_000);
    const send3 = await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    expect(send3.status).toBe(200);
    expect(await send3.json()).toMatchObject({ remainingSends: 0 });

    clock.advanceMs(65_000);
    const send4 = await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    expect(send4.status).toBe(429);
    expect(await errorCode(send4)).toBe('TOO_MANY_OTP_REQUESTS');
  });

  it('rejects trustDevice, client IP switching mid-challenge, cross-user replay, and locks accounts across factors', async () => {
    const fake = createFakeVonage();
    const clock = createMutableClock();
    let currentIp = '203.0.113.10';
    const t = await createTestApp({ clock, clientIp: () => currentIp }, VONAGE_ENABLED_ENV, {
      vonageVerify: fake.client,
    });
    openApp = t;

    const account = await provision(t);
    const otherUser = await provision(t);
    const first = await signIn(t, account.spec.email, account.password);
    const otherChallenge = await signIn(t, otherUser.spec.email, otherUser.password);

    const trustAttempt = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/send',
      { trustDevice: true },
      first.cookie,
    );
    expect(trustAttempt.status).toBe(400);
    expect(await errorCode(trustAttempt)).toBe('TRUST_DEVICE_DISABLED');

    await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    const firstReqId = mustAt(fake.state.sent, 0).requestId;

    // Cross-user isolation: User B cannot verify User A's active OTP code.
    const crossUser = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: mustAt(fake.state.sent, 0).code },
      otherChallenge.cookie,
    );
    expect(crossUser.status).toBe(401);

    // Client IP switches mid-challenge → rejected and Vonage request cancelled!
    currentIp = '198.51.100.77';
    const hijacked = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: mustAt(fake.state.sent, 0).code },
      first.cookie,
    );
    expect(hijacked.status).toBe(401);
    expect(await errorCode(hijacked)).toBe('CHALLENGE_CONTEXT_MISMATCH');
    expect(fake.state.cancelled).toContain(firstReqId);

    // Cross-factor lockout: 3 wrong Vonage attempts exhaust the code, and reaching 10 total locks the account.
    clock.advanceMs(65_000);
    await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    for (let i = 0; i < 3; i++) {
      const bad = await jsonRequest(
        t,
        'POST',
        '/auth/two-factor/vonage/verify',
        { code: '000000' },
        first.cookie,
      );
      expect(bad.status).toBe(401);
    }
    const fourth = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: '000000' },
      first.cookie,
    );
    expect(await errorCode(fourth)).toBe('OTP_HAS_EXPIRED');

    // Simulate 7 additional failed TOTP attempts across fresh challenges (3 Vonage + 4 TOTP + 3 TOTP = 10 → locked).
    clock.advanceMs(65_000);
    const wrongTotp = totp(account.totpSecret ?? '') === '000000' ? '999999' : '000000';
    for (let i = 0; i < 4; i++) {
      await jsonRequest(
        t,
        'POST',
        '/auth/two-factor/verify-totp',
        { code: wrongTotp },
        first.cookie,
      );
    }
    const second = await signIn(t, account.spec.email, account.password);
    for (let i = 0; i < 3; i++) {
      await jsonRequest(
        t,
        'POST',
        '/auth/two-factor/verify-totp',
        { code: wrongTotp },
        second.cookie,
      );
    }
    const [accountUser] = await t.database.db
      .select()
      .from(user)
      .where(eq(user.email, account.spec.email));
    const [otherDbUser] = await t.database.db
      .select()
      .from(user)
      .where(eq(user.email, otherUser.spec.email));
    expect(accountUser).toBeDefined();
    expect(otherDbUser).toBeDefined();
    const [tfRow] = await t.database.db
      .select()
      .from(twoFactor)
      .where(eq(twoFactor.userId, accountUser?.id ?? ''));
    const [otherTfRow] = await t.database.db
      .select()
      .from(twoFactor)
      .where(eq(twoFactor.userId, otherDbUser?.id ?? ''));
    expect(tfRow?.lockedUntil).not.toBeNull();
    expect(otherTfRow?.lockedUntil).toBeNull();

    // Locked account cannot even spend Vonage credits on /send!
    clock.advanceMs(65_000);
    const lockedSend = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/send',
      {},
      second.cookie,
    );
    expect(lockedSend.status).toBe(429);
    expect(await errorCode(lockedSend)).toBe('ACCOUNT_TEMPORARILY_LOCKED');
  });

  it('handles upstream Vonage 503 outages and unroutable .test emails cleanly with problem+json', async () => {
    const fake = createFakeVonage();
    const envNoOverride = {
      VONAGE_2FA_ENABLED: 'true',
      VONAGE_APPLICATION_ID: '00000000-0000-4000-8000-000000000001',
      VONAGE_PRIVATE_KEY: TEST_PEM,
    };
    const t = await createTestApp({}, envNoOverride, { vonageVerify: fake.client });
    openApp = t;

    // Reserved .test domain rejected fail-closed with 422 unprocessable
    const demoAccount = await provision(t);
    const demoLogin = await signIn(t, demoAccount.spec.email, demoAccount.password);
    const unroutable = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/send',
      {},
      demoLogin.cookie,
    );
    expect(unroutable.status).toBe(422);
    expect(await unroutable.json()).toMatchObject({
      type: 'unprocessable',
      operationId: 'sendVonageTwoFactor',
    });

    // Upstream 503 outage on real staff email maps to 503 adapter_unavailable
    const realAccount = await provision(t, staffSpec({ email: 'ops.lead@arbio.com' }));
    const realLogin = await signIn(t, realAccount.spec.email, realAccount.password);
    fake.state.nextSendError = new VonageVerifyError(
      'VONAGE_UNAVAILABLE',
      503,
      'Vonage Verify v2 timed out',
    );
    const outage = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/send',
      {},
      realLogin.cookie,
    );
    expect(outage.status).toBe(503);
    expect(await outage.json()).toMatchObject({
      type: 'adapter_unavailable',
      operationId: 'sendVonageTwoFactor',
    });
  });

  it('supports in-session Step-Up 2FA via Vonage Verify v2 and mints a bound step-up cookie', async () => {
    const fake = createFakeVonage();
    const clock = createMutableClock();
    const t = await createTestApp({ clock }, VONAGE_ENABLED_ENV, { vonageVerify: fake.client });
    openApp = t;

    const account = await provision(t);
    // Anonymous caller cannot trigger step-up.
    expect(
      (await jsonRequest(t, 'POST', '/v1/auth/two-factor/vonage/step-up/send', {})).status,
    ).toBe(401);

    // Sign in with Vonage 2FA first.
    const first = await signIn(t, account.spec.email, account.password);
    await jsonRequest(t, 'POST', '/auth/two-factor/vonage/send', {}, first.cookie);
    const loginVerify = await jsonRequest(
      t,
      'POST',
      '/auth/two-factor/vonage/verify',
      { code: mustAt(fake.state.sent, 0).code },
      first.cookie,
    );
    const staffCookie = mergeCookies(first.cookie, loginVerify);

    // Trigger 2: Step-up challenge inside active session.
    const stepSend = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/step-up/send',
      {},
      staffCookie,
    );
    expect(stepSend.status).toBe(200);
    expect(VonageChallengeSentSchema.safeParse(await stepSend.json()).success).toBe(true);

    const stepVerify = await jsonRequest(
      t,
      'POST',
      '/v1/auth/two-factor/vonage/step-up/verify',
      { code: mustAt(fake.state.sent, 1).code },
      staffCookie,
    );
    expect(stepVerify.status).toBe(200);
    const stepBody = await stepVerify.json();
    expect(VonageStepUpVerifiedSchema.safeParse(stepBody).success).toBe(true);

    const stepSetCookie = stepVerify.headers
      .getSetCookie()
      .find((c) => c.startsWith('arbio.vonage_step_up='));
    expect(stepSetCookie).toMatch(/HttpOnly/i);
    expect(stepSetCookie).toMatch(/SameSite=Strict/i);

    const rawGrant = stepSetCookie?.split('=')[1]?.split(';')[0] ?? '';
    const sess = mustAt(await t.database.db.select().from(session), 0);
    const verifiedClaims = verifyStepUpGrant(t.deps.env.betterAuthSecret, rawGrant, {
      sessionId: sess.id,
      userId: sess.userId,
      nowMs: clock.now().getTime() + 60_000,
    });
    expect(verifiedClaims).not.toBeNull();

    // Expired after 10 minutes.
    expect(
      verifyStepUpGrant(t.deps.env.betterAuthSecret, rawGrant, {
        sessionId: sess.id,
        userId: sess.userId,
        nowMs: clock.now().getTime() + 11 * 60_000,
      }),
    ).toBeNull();
  });
});
