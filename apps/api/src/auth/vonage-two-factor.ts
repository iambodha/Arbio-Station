import { randomBytes } from 'node:crypto';
import type { Clock } from '@arbio-station/tickets';
import { systemClock } from '@arbio-station/tickets';
import type { BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api';
import { deleteSessionCookie, expireCookie, setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';
import type { Env } from '../env.js';
import type { Logger } from '../logging/logger.js';
import {
  hmacSha256Hex,
  maskEmail,
  resolveVonageRecipientEmail,
  sha256Hex,
  signStepUpGrant,
  timingSafeStringEqual,
  VONAGE_CHANNEL_TIMEOUT_SECONDS,
  VONAGE_MAX_SENDS_PER_CHALLENGE,
  VONAGE_MAX_VERIFY_ATTEMPTS,
  VONAGE_RESEND_COOLDOWN_SECONDS,
  VONAGE_STEP_UP_TTL_SECONDS,
  type VonageVerifyClient,
  VonageVerifyError,
} from './vonage-verify.js';

/**
 * ===============================================================================================
 * Native Better Auth Plugin — Vonage Verify v2 Two-Factor Authentication (Login + Step-Up)
 * ===============================================================================================
 *
 * Implements two complete Trigger → Delivery → Verification → Result 2FA flows on top of
 * Vonage Verify v2 (`POST /v2/verify`, `POST /v2/verify/{request_id}`, `DELETE /v2/verify/{id}`):
 *
 *   Flow A — Staff Sign-In 2FA (`/two-factor/vonage/send` + `/two-factor/vonage/verify`):
 *     - Trigger: Password sign-in (`POST /auth/sign-in/email`) sets an `HttpOnly; SameSite=Strict`
 *       signed challenge cookie (`arbio.two_factor`) and NEVER issues a session cookie.
 *     - Delivery: Server looks up the bound user from the challenge cookie and dispatches a
 *       6-digit OTP email through Vonage Verify v2. Even non-TOTP-enrolled accounts are
 *       automatically protected when `VONAGE_2FA_ENABLED=true`.
 *     - Verification: Server submits the user's 6-digit code to Vonage Verify v2 (`checkCode`).
 *     - Result: On `"completed"`, the single-use challenge cookie is atomically consumed and a
 *       new Better Auth session is created with `mfaVerified: true` via `databaseHooks.session`.
 *
 *   Flow B — In-Session Step-Up 2FA (`/two-factor/vonage/step-up/send` + `.../step-up/verify`):
 *     - Trigger: An already MFA-verified staff session requests fresh proof of presence before
 *       high-risk operations (guest-link issuance, sensitive operational changes).
 *     - Delivery & Verification: Identical hardened Vonage Verify v2 email lifecycle.
 *     - Result: Mints a 10-minute HMAC-SHA256 signed `HttpOnly; SameSite=Strict` step-up cookie
 *       (`arbio.vonage_step_up`) bound to `(sessionId, userId)`.
 *
 * Hardened Security Invariants (every control has a dedicated test in `test/vonage-2fa.test.ts`):
 *   1. Feature-flag fail-closed (`VONAGE_2FA_ENABLED`): when `false`, every Vonage endpoint
 *      returns `403 VONAGE_2FA_DISABLED` and Better Auth stays on deterministic local TOTP.
 *   2. Zero PIN & opaque request_id isolation: neither the 6-digit code nor Vonage's `request_id`
 *      is ever returned to browsers or logged; DB rows store only HMAC-keyed metadata.
 *   3. Cryptographic context binding: every challenge binds `(flow, challengeKey, userId, ipHash)`
 *      checked in constant time; mid-challenge IP changes revoke the Vonage `request_id` (401).
 *   4. Active OTP revocation on resend: calling `/send` again actively invokes `DELETE /v2/verify/{id}`
 *      on the prior request so superseded emailed codes are immediately invalidated at Vonage's edge.
 *   5. Credit-preserving multi-layer rate limits & NIST SP 800-63B cross-factor lockout:
 *      - Per-IP Express rate limit (`10/min`) + Better Auth `/two-factor/*` burst limit (`3/10s`).
 *      - 60-second resend cooldown (`429 OTP_RESEND_COOLDOWN`) and max 3 sends per login challenge.
 *      - Max 3 verification attempts per PIN before auto-cancelling the Vonage request.
 *      - Shared account lockout (`auth_two_factor`): 10 consecutive failures across TOTP + Vonage
 *        Email lock the account for 15 minutes and block `/send` before spending Vonage credits.
 *   6. Anti-bypass & cookie hygiene: `trustDevice: true` is refused (`400 TRUST_DEVICE_DISABLED`),
 *      session tokens are never echoed in JSON, and `mfaVerified` can never be mutated post-creation.
 */

export const VONAGE_SEND_PATH = '/two-factor/vonage/send';
export const VONAGE_VERIFY_PATH = '/two-factor/vonage/verify';
export const VONAGE_STEP_UP_SEND_PATH = '/two-factor/vonage/step-up/send';
export const VONAGE_STEP_UP_VERIFY_PATH = '/two-factor/vonage/step-up/verify';
export const VONAGE_STEP_UP_COOKIE_NAME = 'vonage_step_up';

const TWO_FACTOR_COOKIE_NAME = 'two_factor';
const TWO_FACTOR_COOKIE_MAX_AGE_SECONDS = 600;
const ACCOUNT_LOCKOUT_MAX_ATTEMPTS = 10;
const ACCOUNT_LOCKOUT_DURATION_MS = 15 * 60 * 1_000;

const OptionalSendBodySchema = z
  .object({
    trustDevice: z.boolean().optional(),
  })
  .optional();

const VerifyBodySchema = z.object({
  code: z.string(),
  trustDevice: z.boolean().optional(),
});

const StoredChallengeSchema = z.object({
  requestId: z.string().min(8).max(128),
  userId: z.string().min(1),
  ipHash: z.string().length(64),
  maskedTo: z.string().min(3).max(320),
  sendCount: z.number().int().min(1),
  failedAttempts: z.number().int().min(0),
  sentAtMs: z.number().int(),
  expiresAtMs: z.number().int(),
});
type StoredChallenge = z.infer<typeof StoredChallengeSchema>;

interface TwoFactorRow {
  readonly id: string;
  readonly userId: string;
  readonly failedVerificationCount?: number | null;
  readonly lockedUntil?: Date | string | null;
}

export interface VonageTwoFactorPluginOptions {
  readonly env: Env;
  readonly logger: Logger;
  readonly client: VonageVerifyClient;
  readonly clock?: Clock;
  readonly clientIpHeader: string;
  /** True only on the server-side provisioning instance (`provisionStaffAccounts`). */
  readonly isProvisioner?: boolean;
  readonly resendCooldownSeconds?: number;
  readonly maxSendsPerChallenge?: number;
  readonly maxVerifyAttempts?: number;
  readonly channelTimeoutSeconds?: number;
  readonly stepUpTtlSeconds?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const throwForVonageError = (err: unknown): never => {
  if (err instanceof APIError) throw err;
  if (err instanceof VonageVerifyError) {
    if (err.status === 422) {
      throw new APIError('UNPROCESSABLE_ENTITY', { code: err.code, message: err.message });
    }
    if (err.status === 429) {
      throw new APIError('TOO_MANY_REQUESTS', { code: err.code, message: err.message });
    }
    throw new APIError('SERVICE_UNAVAILABLE', { code: err.code, message: err.message });
  }
  throw new APIError('SERVICE_UNAVAILABLE', {
    code: 'VONAGE_UNAVAILABLE',
    message: 'Verification provider is temporarily unavailable',
  });
};

export const vonageTwoFactor = (opts: VonageTwoFactorPluginOptions): BetterAuthPlugin => {
  const clock = opts.clock ?? systemClock;
  const resendCooldownMs = (opts.resendCooldownSeconds ?? VONAGE_RESEND_COOLDOWN_SECONDS) * 1_000;
  const maxSends = opts.maxSendsPerChallenge ?? VONAGE_MAX_SENDS_PER_CHALLENGE;
  const maxAttempts = opts.maxVerifyAttempts ?? VONAGE_MAX_VERIFY_ATTEMPTS;
  const channelTimeoutSeconds = opts.channelTimeoutSeconds ?? VONAGE_CHANNEL_TIMEOUT_SECONDS;
  const stepUpTtlSeconds = opts.stepUpTtlSeconds ?? VONAGE_STEP_UP_TTL_SECONDS;

  /** Fail-closed feature flag gate: refuses all Vonage endpoints unless VONAGE_2FA_ENABLED=true. */
  const assertEnabled = (): void => {
    if (!opts.env.vonage2faEnabled) {
      throw new APIError('FORBIDDEN', {
        code: 'VONAGE_2FA_DISABLED',
        message: 'Vonage 2FA is not enabled in this environment',
      });
    }
  };

  /** Trusted devices are forbidden so every sign-in enforces a fresh second factor. */
  const refuseTrustDevice = (trustDevice: boolean | undefined): void => {
    if (trustDevice === true) {
      throw new APIError('BAD_REQUEST', {
        code: 'TRUST_DEVICE_DISABLED',
        message: 'Trusted devices are disabled: every sign-in needs a verification code',
      });
    }
  };

  /** Binds the challenge to the server-resolved client IP (never trusted from raw client headers). */
  const ipHashOf = (headers: Headers | undefined): string => {
    const ip = headers?.get(opts.clientIpHeader)?.trim() || 'unknown';
    return sha256Hex(`ip:${ip}`);
  };

  /** HMAC-keyed storage identifier prevents cross-user or cross-flow challenge lookup collisions. */
  const challengeStateId = (flow: 'login' | 'step_up', key: string, userId: string): string =>
    `vonage-2fa:${hmacSha256Hex(opts.env.betterAuthSecret, `${flow}:${key}:${userId}`)}`;

  const readStoredChallenge = async (
    internalAdapter: {
      findVerificationValue(id: string): Promise<{ value: string; expiresAt: Date } | null>;
    },
    identifier: string,
  ): Promise<StoredChallenge | null> => {
    const found = await internalAdapter.findVerificationValue(identifier);
    if (!found) return null;
    try {
      const parsed = StoredChallengeSchema.safeParse(JSON.parse(found.value));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  const writeStoredChallenge = async (
    internalAdapter: {
      deleteVerificationByIdentifier(id: string): Promise<void>;
      createVerificationValue(input: {
        identifier: string;
        value: string;
        expiresAt: Date;
      }): Promise<unknown>;
    },
    identifier: string,
    state: StoredChallenge,
  ): Promise<void> => {
    await internalAdapter.deleteVerificationByIdentifier(identifier).catch(() => undefined);
    await internalAdapter.createVerificationValue({
      identifier,
      value: JSON.stringify(state),
      expiresAt: new Date(state.expiresAtMs),
    });
  };

  /**
   * NIST SP 800-63B cross-factor lockout gate: shares `failedVerificationCount` / `lockedUntil`
   * in `auth_two_factor` with TOTP so attackers cannot split brute-force guesses across factors.
   */
  const assertNotLocked = async (
    adapter: {
      findOne<T>(q: {
        model: string;
        where: Array<{ field: string; value: string }>;
      }): Promise<T | null>;
      update(q: {
        model: string;
        where: Array<{ field: string; value: string }>;
        update: Record<string, unknown>;
      }): Promise<unknown>;
    },
    userId: string,
    nowMs: number,
  ): Promise<TwoFactorRow | null> => {
    const row = await adapter.findOne<TwoFactorRow>({
      model: 'twoFactor',
      where: [{ field: 'userId', value: userId }],
    });
    if (!row?.lockedUntil) return row;
    const lockedUntilMs = new Date(row.lockedUntil).getTime();
    if (lockedUntilMs > nowMs) {
      throw new APIError('TOO_MANY_REQUESTS', {
        code: 'ACCOUNT_TEMPORARILY_LOCKED',
        message: 'Too many failed verification attempts. Account is temporarily locked.',
      });
    }
    await adapter.update({
      model: 'twoFactor',
      where: [{ field: 'id', value: row.id }],
      update: { failedVerificationCount: 0, lockedUntil: null },
    });
    return { ...row, failedVerificationCount: 0, lockedUntil: null };
  };

  const recordFailure = async (
    adapter: {
      update(q: {
        model: string;
        where: Array<{ field: string; value: string }>;
        update: Record<string, unknown>;
      }): Promise<unknown>;
    },
    row: TwoFactorRow | null,
    userId: string,
    nowMs: number,
  ): Promise<void> => {
    if (!row) return;
    const nextCount = (row.failedVerificationCount ?? 0) + 1;
    const lockedUntil =
      nextCount >= ACCOUNT_LOCKOUT_MAX_ATTEMPTS
        ? new Date(nowMs + ACCOUNT_LOCKOUT_DURATION_MS)
        : null;
    await adapter.update({
      model: 'twoFactor',
      where: [{ field: 'id', value: row.id }],
      update: {
        failedVerificationCount: nextCount,
        ...(lockedUntil ? { lockedUntil } : {}),
      },
    });
    if (lockedUntil) {
      opts.logger.warn('auth.vonage_2fa.account_locked', {
        userId,
        failedVerificationCount: nextCount,
      });
    }
  };

  const resetFailures = async (
    adapter: {
      update(q: {
        model: string;
        where: Array<{ field: string; value: string }>;
        update: Record<string, unknown>;
      }): Promise<unknown>;
    },
    row: TwoFactorRow | null,
  ): Promise<void> => {
    if (!row) return;
    await adapter.update({
      model: 'twoFactor',
      where: [{ field: 'id', value: row.id }],
      update: { failedVerificationCount: 0, lockedUntil: null },
    });
  };

  const sendOtpForTarget = async (params: {
    readonly flow: 'login' | 'step_up';
    readonly key: string;
    readonly user: { readonly id: string; readonly email: string };
    readonly headers: Headers | undefined;
    readonly internalAdapter: {
      findVerificationValue(id: string): Promise<{ value: string; expiresAt: Date } | null>;
      deleteVerificationByIdentifier(id: string): Promise<void>;
      createVerificationValue(input: {
        identifier: string;
        value: string;
        expiresAt: Date;
      }): Promise<unknown>;
    };
    readonly onExhaustedSends?: () => Promise<void>;
  }) => {
    const nowMs = clock.now().getTime();
    const stateId = challengeStateId(params.flow, params.key, params.user.id);
    const existing = await readStoredChallenge(params.internalAdapter, stateId);

    if (existing && existing.expiresAtMs > nowMs) {
      const elapsedMs = nowMs - existing.sentAtMs;
      if (elapsedMs < resendCooldownMs) {
        const waitSec = Math.max(1, Math.ceil((resendCooldownMs - elapsedMs) / 1_000));
        throw new APIError('TOO_MANY_REQUESTS', {
          code: 'OTP_RESEND_COOLDOWN',
          message: `Please wait ${waitSec}s before requesting another verification code`,
        });
      }
      if (existing.sendCount >= maxSends) {
        await opts.client.cancel(existing.requestId);
        await params.internalAdapter.deleteVerificationByIdentifier(stateId).catch(() => undefined);
        await params.onExhaustedSends?.();
        throw new APIError('TOO_MANY_REQUESTS', {
          code: 'TOO_MANY_OTP_REQUESTS',
          message: 'Maximum verification codes sent for this challenge; sign in again',
        });
      }
      // Actively cancel superseded Vonage request so older emailed codes die immediately.
      await opts.client.cancel(existing.requestId);
    }

    let toEmail: string;
    let sent: { readonly requestId: string };
    try {
      toEmail = resolveVonageRecipientEmail(params.user.email, opts.env);
      sent = await opts.client.sendEmailOtp({
        toEmail,
        brand: opts.env.vonageVerifyBrand,
        channelTimeoutSeconds,
        clientRef: `arbio-${params.flow}-${params.user.id.slice(0, 12)}`,
      });
    } catch (err) {
      opts.logger.error('auth.vonage_2fa.send_failed', {
        flow: params.flow,
        userId: params.user.id,
        errorName: err instanceof Error ? err.name : 'UnknownError',
      });
      return throwForVonageError(err);
    }

    const sendCount = (existing && existing.expiresAtMs > nowMs ? existing.sendCount : 0) + 1;
    const maskedTo = maskEmail(toEmail);
    const expiresAtMs = nowMs + channelTimeoutSeconds * 1_000;
    await writeStoredChallenge(params.internalAdapter, stateId, {
      requestId: sent.requestId,
      userId: params.user.id,
      ipHash: ipHashOf(params.headers),
      maskedTo,
      sendCount,
      failedAttempts: 0,
      sentAtMs: nowMs,
      expiresAtMs,
    });

    // Structured audit telemetry: logs opaque userId + vonageRequestId only (never PII or codes).
    opts.logger.info('auth.vonage_2fa.sent', {
      flow: params.flow,
      userId: params.user.id,
      vonageRequestId: sent.requestId,
      channel: 'email',
      sendCount,
    });

    return {
      sent: true as const,
      channel: 'email' as const,
      maskedTo,
      expiresInSeconds: channelTimeoutSeconds,
      resendAfterSeconds: Math.ceil(resendCooldownMs / 1_000),
      remainingSends: Math.max(0, maxSends - sendCount),
    };
  };

  return {
    id: 'vonage-two-factor',
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === '/sign-in/email',
          handler: createAuthMiddleware(async (ctx) => {
            if (!opts.env.vonage2faEnabled || opts.isProvisioner) return undefined;
            const returned = ctx.context.returned;
            if (isRecord(returned) && returned.twoFactorRedirect === true) {
              const existing = Array.isArray(returned.twoFactorMethods)
                ? returned.twoFactorMethods.filter((m): m is string => typeof m === 'string')
                : [];
              const methods = ['vonage_email', ...existing.filter((m) => m !== 'vonage_email')];
              return ctx.json({
                ...returned,
                twoFactorMethods: methods,
                preferredTwoFactorMethod: 'vonage_email',
              });
            }
            // When VONAGE_2FA_ENABLED=true, even staff accounts that never scanned a TOTP QR
            // code are forced through a Vonage Email 2FA challenge instead of receiving a
            // password-only session cookie.
            const newSession = ctx.context.newSession;
            if (newSession && !newSession.user.twoFactorEnabled) {
              deleteSessionCookie(ctx, true);
              await ctx.context.internalAdapter.deleteSession(newSession.session.token);
              ctx.context.setNewSession(null);
              const twoFactorCookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE_NAME, {
                maxAge: TWO_FACTOR_COOKIE_MAX_AGE_SECONDS,
              });
              const identifier = `2fa-${randomBytes(15).toString('base64url')}`;
              const expiresAt = new Date(
                clock.now().getTime() + TWO_FACTOR_COOKIE_MAX_AGE_SECONDS * 1_000,
              );
              await ctx.context.internalAdapter.createVerificationValue({
                value: newSession.user.id,
                identifier,
                expiresAt,
              });
              await ctx.setSignedCookie(
                twoFactorCookie.name,
                identifier,
                ctx.context.secret,
                twoFactorCookie.attributes,
              );
              return ctx.json({
                twoFactorRedirect: true,
                twoFactorMethods: ['vonage_email'],
                preferredTwoFactorMethod: 'vonage_email',
              });
            }
            return undefined;
          }),
        },
        {
          matcher: (ctx) => ctx.path === '/get-session',
          handler: createAuthMiddleware(async (ctx) => {
            if (!opts.env.vonage2faEnabled) return undefined;
            const returned = ctx.context.returned;
            if (isRecord(returned)) {
              return ctx.json({ ...returned, vonage2faEnabled: true });
            }
            return undefined;
          }),
        },
      ],
    },
    endpoints: {
      sendVonageTwoFactor: createAuthEndpoint(
        VONAGE_SEND_PATH,
        {
          method: 'POST',
          body: OptionalSendBodySchema,
        },
        async (ctx) => {
          assertEnabled();
          refuseTrustDevice(ctx.body?.trustDevice);

          const activeSession = await getSessionFromCtx(ctx);
          if (activeSession) {
            const mfaVerified =
              (activeSession.session as Record<string, unknown>).mfaVerified === true;
            if (mfaVerified) {
              throw new APIError('CONFLICT', {
                code: 'ALREADY_MFA_VERIFIED',
                message: 'Session is already 2FA-verified; use step-up verification instead',
              });
            }
            const nowMs = clock.now().getTime();
            await assertNotLocked(ctx.context.adapter, activeSession.user.id, nowMs);
            const result = await sendOtpForTarget({
              flow: 'login',
              key: `pre-session:${activeSession.session.id}`,
              user: activeSession.user,
              headers: ctx.headers,
              internalAdapter: ctx.context.internalAdapter,
            });
            return ctx.json(result);
          }

          const twoFactorCookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE_NAME);
          const signedCookie = await ctx.getSignedCookie(twoFactorCookie.name, ctx.context.secret);
          if (!signedCookie) {
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_TWO_FACTOR_COOKIE',
              message: 'Invalid or missing two-factor challenge cookie',
            });
          }
          const challenge = await ctx.context.internalAdapter.findVerificationValue(signedCookie);
          const nowMs = clock.now().getTime();
          if (!challenge || new Date(challenge.expiresAt).getTime() <= nowMs) {
            expireCookie(ctx, twoFactorCookie);
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_TWO_FACTOR_COOKIE',
              message: 'Two-factor challenge expired; sign in again',
            });
          }
          const user = await ctx.context.internalAdapter.findUserById(challenge.value);
          if (!user) {
            expireCookie(ctx, twoFactorCookie);
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_TWO_FACTOR_COOKIE',
              message: 'Invalid two-factor challenge',
            });
          }

          await assertNotLocked(ctx.context.adapter, user.id, nowMs);
          const result = await sendOtpForTarget({
            flow: 'login',
            key: signedCookie,
            user,
            headers: ctx.headers,
            internalAdapter: ctx.context.internalAdapter,
            onExhaustedSends: async () => {
              await ctx.context.internalAdapter
                .deleteVerificationByIdentifier(signedCookie)
                .catch(() => undefined);
              expireCookie(ctx, twoFactorCookie);
            },
          });
          return ctx.json(result);
        },
      ),

      verifyVonageTwoFactor: createAuthEndpoint(
        VONAGE_VERIFY_PATH,
        {
          method: 'POST',
          body: VerifyBodySchema,
        },
        async (ctx) => {
          assertEnabled();
          refuseTrustDevice(ctx.body.trustDevice);
          const code = ctx.body.code.trim();
          if (!/^\d{6}$/.test(code)) {
            throw new APIError('BAD_REQUEST', {
              code: 'INVALID_CODE_FORMAT',
              message: 'Verification code must be a 6-digit number',
            });
          }

          const nowMs = clock.now().getTime();
          const activeSession = await getSessionFromCtx(ctx);
          const twoFactorCookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE_NAME);

          let user: {
            id: string;
            email: string;
            name: string;
            twoFactorEnabled?: boolean | null;
          };
          let challengeKey: string;
          let signedCookie: string | null = null;

          if (activeSession) {
            const mfaVerified =
              (activeSession.session as Record<string, unknown>).mfaVerified === true;
            if (mfaVerified) {
              throw new APIError('CONFLICT', {
                code: 'ALREADY_MFA_VERIFIED',
                message: 'Session is already 2FA-verified',
              });
            }
            user = activeSession.user as typeof user;
            challengeKey = `pre-session:${activeSession.session.id}`;
          } else {
            signedCookie =
              (await ctx.getSignedCookie(twoFactorCookie.name, ctx.context.secret)) || null;
            if (!signedCookie) {
              throw new APIError('UNAUTHORIZED', {
                code: 'INVALID_TWO_FACTOR_COOKIE',
                message: 'Invalid or missing two-factor challenge cookie',
              });
            }
            const challenge = await ctx.context.internalAdapter.findVerificationValue(signedCookie);
            if (!challenge || new Date(challenge.expiresAt).getTime() <= nowMs) {
              expireCookie(ctx, twoFactorCookie);
              throw new APIError('UNAUTHORIZED', {
                code: 'INVALID_TWO_FACTOR_COOKIE',
                message: 'Two-factor challenge expired; sign in again',
              });
            }
            const foundUser = await ctx.context.internalAdapter.findUserById(challenge.value);
            if (!foundUser) {
              expireCookie(ctx, twoFactorCookie);
              throw new APIError('UNAUTHORIZED', {
                code: 'INVALID_TWO_FACTOR_COOKIE',
                message: 'Invalid two-factor challenge',
              });
            }
            user = foundUser as typeof user;
            challengeKey = signedCookie;
          }

          const twoFactorRow = await assertNotLocked(ctx.context.adapter, user.id, nowMs);
          const stateId = challengeStateId('login', challengeKey, user.id);
          const state = await readStoredChallenge(ctx.context.internalAdapter, stateId);
          if (!state || state.expiresAtMs <= nowMs) {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            throw new APIError('UNAUTHORIZED', {
              code: 'OTP_HAS_EXPIRED',
              message: 'Verification code expired or not yet sent; request a new code',
            });
          }

          // Constant-time client IP binding check defeats cookie/session fixation across networks.
          if (
            state.userId !== user.id ||
            !timingSafeStringEqual(state.ipHash, ipHashOf(ctx.headers))
          ) {
            await opts.client.cancel(state.requestId);
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            opts.logger.warn('auth.vonage_2fa.context_mismatch', {
              flow: 'login',
              userId: user.id,
            });
            throw new APIError('UNAUTHORIZED', {
              code: 'CHALLENGE_CONTEXT_MISMATCH',
              message: 'Verification context changed; request a new verification code',
            });
          }

          if (state.failedAttempts >= maxAttempts) {
            await opts.client.cancel(state.requestId);
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            throw new APIError('UNAUTHORIZED', {
              code: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
              message: 'Too many incorrect attempts; request a new verification code',
            });
          }

          let outcome: Awaited<ReturnType<VonageVerifyClient['checkCode']>>;
          try {
            outcome = await opts.client.checkCode(state.requestId, code);
          } catch (err) {
            return throwForVonageError(err);
          }

          if (outcome.status === 'verified') {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            await resetFailures(ctx.context.adapter, twoFactorRow);

            // Atomic single-use consumption prevents replaying a captured challenge cookie.
            if (signedCookie) {
              const consumed =
                await ctx.context.internalAdapter.consumeVerificationValue(signedCookie);
              if (!consumed || consumed.value !== user.id) {
                expireCookie(ctx, twoFactorCookie);
                throw new APIError('UNAUTHORIZED', {
                  code: 'INVALID_TWO_FACTOR_COOKIE',
                  message: 'Two-factor challenge was already consumed',
                });
              }
              await ctx.context.internalAdapter
                .deleteVerificationByIdentifier(`2fa-attempts-${signedCookie}`)
                .catch(() => undefined);
              expireCookie(ctx, twoFactorCookie);
            }

            let effectiveUser = user;
            if (!user.twoFactorEnabled) {
              effectiveUser = (await ctx.context.internalAdapter.updateUser(user.id, {
                twoFactorEnabled: true,
              })) as typeof user;
            }
            if (activeSession) {
              await ctx.context.internalAdapter.deleteSession(activeSession.session.token);
            }

            const dontRemember = await ctx.getSignedCookie(
              ctx.context.authCookies.dontRememberToken.name,
              ctx.context.secret,
            );
            // Triggers `databaseHooks.session.create.before`, stamping `mfaVerified = true`.
            const createdSession = await ctx.context.internalAdapter.createSession(
              effectiveUser.id,
              Boolean(dontRemember),
            );
            if (!createdSession) {
              throw new APIError('SERVICE_UNAVAILABLE', {
                code: 'FAILED_TO_CREATE_SESSION',
                message: 'Failed to create authenticated session',
              });
            }
            await setSessionCookie(ctx, {
              session: createdSession,
              user: effectiveUser as Parameters<typeof setSessionCookie>[1]['user'],
            });

            opts.logger.info('auth.vonage_2fa.verified', {
              flow: 'login',
              userId: effectiveUser.id,
              sessionId: createdSession.id,
              vonageRequestId: state.requestId,
            });

            return ctx.json({
              token: createdSession.token,
              user: {
                id: effectiveUser.id,
                email: effectiveUser.email,
                name: effectiveUser.name,
                twoFactorEnabled: Boolean(effectiveUser.twoFactorEnabled ?? true),
              },
            });
          }

          if (outcome.status === 'invalid_code') {
            const nextAttempts = state.failedAttempts + 1;
            await recordFailure(ctx.context.adapter, twoFactorRow, user.id, nowMs);
            if (nextAttempts >= maxAttempts) {
              await opts.client.cancel(state.requestId);
              await ctx.context.internalAdapter
                .deleteVerificationByIdentifier(stateId)
                .catch(() => undefined);
            } else {
              await writeStoredChallenge(ctx.context.internalAdapter, stateId, {
                ...state,
                failedAttempts: nextAttempts,
              });
            }
            opts.logger.warn('auth.vonage_2fa.failed', {
              flow: 'login',
              userId: user.id,
              reason: 'invalid_code',
              attempts: nextAttempts,
            });
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_CODE',
              message: 'Invalid verification code',
            });
          }

          if (outcome.status === 'expired_or_max_attempts') {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            await recordFailure(ctx.context.adapter, twoFactorRow, user.id, nowMs);
            opts.logger.warn('auth.vonage_2fa.failed', {
              flow: 'login',
              userId: user.id,
              reason: 'expired_or_max_attempts',
            });
            throw new APIError('UNAUTHORIZED', {
              code: 'OTP_HAS_EXPIRED',
              message: 'Verification code expired or exceeded maximum attempts; request a new code',
            });
          }

          if (outcome.status === 'conflict') {
            throw new APIError('CONFLICT', {
              code: 'VERIFICATION_CONFLICT',
              message: 'Verification state conflict; try again or request a new code',
            });
          }

          throw new APIError('TOO_MANY_REQUESTS', {
            code: 'RATE_LIMITED',
            message: 'Too many verification checks; wait a moment and try again',
          });
        },
      ),

      sendVonageStepUp: createAuthEndpoint(
        VONAGE_STEP_UP_SEND_PATH,
        {
          method: 'POST',
          body: OptionalSendBodySchema,
        },
        async (ctx) => {
          assertEnabled();
          refuseTrustDevice(ctx.body?.trustDevice);

          const activeSession = await getSessionFromCtx(ctx);
          if (!activeSession) {
            throw new APIError('UNAUTHORIZED', {
              code: 'UNAUTHENTICATED',
              message: 'Staff sign-in required',
            });
          }
          if ((activeSession.session as Record<string, unknown>).mfaVerified !== true) {
            throw new APIError('FORBIDDEN', {
              code: 'MFA_REQUIRED',
              message: 'Two-factor verification required before step-up authentication',
            });
          }

          const nowMs = clock.now().getTime();
          await assertNotLocked(ctx.context.adapter, activeSession.user.id, nowMs);
          const result = await sendOtpForTarget({
            flow: 'step_up',
            key: activeSession.session.id,
            user: activeSession.user,
            headers: ctx.headers,
            internalAdapter: ctx.context.internalAdapter,
          });
          return ctx.json(result);
        },
      ),

      verifyVonageStepUp: createAuthEndpoint(
        VONAGE_STEP_UP_VERIFY_PATH,
        {
          method: 'POST',
          body: VerifyBodySchema,
        },
        async (ctx) => {
          assertEnabled();
          refuseTrustDevice(ctx.body.trustDevice);
          const code = ctx.body.code.trim();
          if (!/^\d{6}$/.test(code)) {
            throw new APIError('BAD_REQUEST', {
              code: 'INVALID_CODE_FORMAT',
              message: 'Verification code must be a 6-digit number',
            });
          }

          const activeSession = await getSessionFromCtx(ctx);
          if (!activeSession) {
            throw new APIError('UNAUTHORIZED', {
              code: 'UNAUTHENTICATED',
              message: 'Staff sign-in required',
            });
          }
          if ((activeSession.session as Record<string, unknown>).mfaVerified !== true) {
            throw new APIError('FORBIDDEN', {
              code: 'MFA_REQUIRED',
              message: 'Two-factor verification required before step-up authentication',
            });
          }

          const nowMs = clock.now().getTime();
          const user = activeSession.user;
          const twoFactorRow = await assertNotLocked(ctx.context.adapter, user.id, nowMs);
          const stateId = challengeStateId('step_up', activeSession.session.id, user.id);
          const state = await readStoredChallenge(ctx.context.internalAdapter, stateId);
          if (!state || state.expiresAtMs <= nowMs) {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            throw new APIError('UNAUTHORIZED', {
              code: 'OTP_HAS_EXPIRED',
              message: 'Step-up verification code expired or not yet sent; request a new code',
            });
          }

          if (
            state.userId !== user.id ||
            !timingSafeStringEqual(state.ipHash, ipHashOf(ctx.headers))
          ) {
            await opts.client.cancel(state.requestId);
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            opts.logger.warn('auth.vonage_2fa.context_mismatch', {
              flow: 'step_up',
              userId: user.id,
            });
            throw new APIError('UNAUTHORIZED', {
              code: 'CHALLENGE_CONTEXT_MISMATCH',
              message: 'Step-up verification context changed; request a new code',
            });
          }

          if (state.failedAttempts >= maxAttempts) {
            await opts.client.cancel(state.requestId);
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            throw new APIError('UNAUTHORIZED', {
              code: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
              message: 'Too many incorrect attempts; request a new step-up code',
            });
          }

          let outcome: Awaited<ReturnType<VonageVerifyClient['checkCode']>>;
          try {
            outcome = await opts.client.checkCode(state.requestId, code);
          } catch (err) {
            return throwForVonageError(err);
          }

          if (outcome.status === 'verified') {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            await resetFailures(ctx.context.adapter, twoFactorRow);

            const expiresAtMs = nowMs + stepUpTtlSeconds * 1_000;
            const stepUpToken = signStepUpGrant(opts.env.betterAuthSecret, {
              sessionId: activeSession.session.id,
              userId: user.id,
              verifiedAtMs: nowMs,
              expiresAtMs,
            });
            const stepUpCookie = ctx.context.createAuthCookie(VONAGE_STEP_UP_COOKIE_NAME, {
              maxAge: stepUpTtlSeconds,
            });
            ctx.setCookie(stepUpCookie.name, stepUpToken, stepUpCookie.attributes);

            opts.logger.info('auth.vonage_2fa.verified', {
              flow: 'step_up',
              userId: user.id,
              sessionId: activeSession.session.id,
              vonageRequestId: state.requestId,
            });

            return ctx.json({
              verified: true as const,
              method: 'vonage_email' as const,
              verifiedAt: new Date(nowMs).toISOString(),
              expiresAt: new Date(expiresAtMs).toISOString(),
            });
          }

          if (outcome.status === 'invalid_code') {
            const nextAttempts = state.failedAttempts + 1;
            await recordFailure(ctx.context.adapter, twoFactorRow, user.id, nowMs);
            if (nextAttempts >= maxAttempts) {
              await opts.client.cancel(state.requestId);
              await ctx.context.internalAdapter
                .deleteVerificationByIdentifier(stateId)
                .catch(() => undefined);
            } else {
              await writeStoredChallenge(ctx.context.internalAdapter, stateId, {
                ...state,
                failedAttempts: nextAttempts,
              });
            }
            opts.logger.warn('auth.vonage_2fa.failed', {
              flow: 'step_up',
              userId: user.id,
              reason: 'invalid_code',
              attempts: nextAttempts,
            });
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_CODE',
              message: 'Invalid verification code',
            });
          }

          if (outcome.status === 'expired_or_max_attempts') {
            await ctx.context.internalAdapter
              .deleteVerificationByIdentifier(stateId)
              .catch(() => undefined);
            await recordFailure(ctx.context.adapter, twoFactorRow, user.id, nowMs);
            throw new APIError('UNAUTHORIZED', {
              code: 'OTP_HAS_EXPIRED',
              message: 'Verification code expired or exceeded maximum attempts; request a new code',
            });
          }

          if (outcome.status === 'conflict') {
            throw new APIError('CONFLICT', {
              code: 'VERIFICATION_CONFLICT',
              message: 'Verification state conflict; try again or request a new code',
            });
          }

          throw new APIError('TOO_MANY_REQUESTS', {
            code: 'RATE_LIMITED',
            message: 'Too many verification checks; wait a moment and try again',
          });
        },
      ),
    },
  };
};
