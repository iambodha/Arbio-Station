import type { Clock } from '@arbio-station/tickets';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';
import type { Db } from '../db/client.js';
import { authSchema } from '../db/schema.js';
import type { Env } from '../env.js';
import type { Logger } from '../logging/logger.js';
import { VONAGE_VERIFY_PATH, vonageTwoFactor } from './vonage-two-factor.js';
import { createLazyVonageVerifyClient, type VonageVerifyClient } from './vonage-verify.js';

/**
 * Better Auth for staff: email + password + mandatory 2FA (Vonage Verify v2 Email OTP when
 * `VONAGE_2FA_ENABLED=true`, or deterministic local TOTP when `VONAGE_2FA_ENABLED=false`).
 *
 * Unbypassable MFA enforcement architecture:
 * - Every session row carries `mfaVerified` with `input: false` (clients can never supply it).
 * - `databaseHooks.session.create.before` sets `mfaVerified = true` ONLY when created by
 *   `/two-factor/verify-totp` or (when `VONAGE_2FA_ENABLED=true`) `/two-factor/vonage/verify`.
 * - `databaseHooks.session.update.before` refuses any write touching `mfaVerified`.
 * - `cookieCache` is disabled: every staff request checks the authoritative SQL session row.
 * - `requireStaff` (staff.ts) admits only sessions with `mfaVerified === true`.
 * - Trusted devices are disabled (`TRUST_DEVICE_DISABLED`), 2FA cannot be disabled via HTTP,
 *   and only strictly allowlisted `/auth/*` routes are mounted (see `AUTH_ROUTES` in routes.ts).
 */

export const AUTH_BASE_PATH = '/auth';
export const TOTP_VERIFY_PATH = '/two-factor/verify-totp';
const MFA_VERIFIED_PATHS: ReadonlySet<string> = new Set([TOTP_VERIFY_PATH, VONAGE_VERIFY_PATH]);
/** Header the API sets (and strips from clients) with the resolved client IP for Better Auth. */
export const CLIENT_IP_HEADER = 'x-arbio-client-ip';

/** Staff sessions last one long shift and are refreshed hourly while in use. */
export const SESSION_EXPIRES_IN_SECONDS = 12 * 60 * 60;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60;

export interface AuthOptions {
  readonly db: Db;
  readonly env: Env;
  readonly logger: Logger;
  readonly clock?: Clock;
  readonly vonageVerify?: VonageVerifyClient;
  /**
   * Server-side sign-up for provisioning (seed script, tests). The app's instance keeps it
   * off, and /auth/sign-up is not routed at all.
   */
  readonly allowSignUp?: boolean;
}

export const createAuth = ({
  db,
  env,
  logger,
  clock,
  vonageVerify,
  allowSignUp = false,
}: AuthOptions) =>
  betterAuth({
    appName: 'Arbio Station',
    baseURL: env.betterAuthUrl,
    basePath: AUTH_BASE_PATH,
    secret: env.betterAuthSecret,
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
    trustedOrigins: [...env.allowedOrigins],
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !allowSignUp,
      autoSignIn: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    user: {
      additionalFields: {
        team: { type: 'string', required: false, input: false },
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
        senior: { type: 'boolean', required: false, defaultValue: false, input: false },
        staffId: { type: 'string', required: false, input: false },
        tenantId: { type: 'string', required: false, input: false },
      },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: false },
      additionalFields: {
        mfaVerified: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    account: {
      encryptOAuthTokens: true,
    },
    // Defence in depth only: Better Auth's limiter keeps a process-global memory store, so it
    // runs in production; the API's own limiter (security/rate-limit.ts) always runs.
    rateLimit: { enabled: env.isProduction, window: 60, max: 100 },
    advanced: {
      useSecureCookies: env.isProduction,
      cookiePrefix: 'arbio',
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'strict',
        secure: env.isProduction,
        path: '/',
      },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => ({
            data: {
              ...session,
              mfaVerified:
                context?.path === TOTP_VERIFY_PATH ||
                (env.vonage2faEnabled && context?.path === VONAGE_VERIFY_PATH),
            },
          }),
        },
        update: {
          // Nothing may flip the flag on an existing session: refuse such an update.
          before: async (data) => !('mfaVerified' in data),
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          ctx.path &&
          MFA_VERIFIED_PATHS.has(ctx.path) &&
          (ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice === true
        ) {
          throw new APIError('BAD_REQUEST', {
            code: 'TRUST_DEVICE_DISABLED',
            message: 'Trusted devices are disabled: every sign-in needs a TOTP code',
          });
        }
      }),
    },
    plugins: [
      twoFactor({
        issuer: 'Arbio Station',
        totpOptions: { digits: 6, period: 30 },
        skipVerificationOnEnable: false,
      }),
      vonageTwoFactor({
        env,
        logger,
        clock,
        client: vonageVerify ?? createLazyVonageVerifyClient(env),
        clientIpHeader: CLIENT_IP_HEADER,
        isProvisioner: allowSignUp,
      }),
    ],
    logger: {
      level: 'warn',
      log: (level, message, ...args) => {
        const fields = { source: 'better-auth', args };
        if (level === 'error') logger.error(message, fields);
        else if (level === 'warn') logger.warn(message, fields);
        else logger.debug(message, fields);
      },
    },
  });

export type Auth = ReturnType<typeof createAuth>;
