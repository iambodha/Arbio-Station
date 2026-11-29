import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';
import type { Db } from '../db/client.js';
import { authSchema } from '../db/schema.js';
import type { Env } from '../env.js';
import type { Logger } from '../logging/logger.js';

/**
 * Better Auth for staff: email + password, mandatory TOTP.
 *
 * How 2FA is enforced (and why it cannot be bypassed):
 * - Every session row has `mfaVerified`, an additional field with input: false (no request
 *   can set it). A database hook sets it on creation: true only when the session is created
 *   by `/two-factor/verify-totp` (the sign-in challenge, or finishing enrolment), false for
 *   every other path (password sign-in of a not-yet-enrolled user, trusted device, …).
 * - Sessions are never cached in cookies (cookieCache off): each request reads the row.
 * - requireStaff (staff.ts) admits only sessions with mfaVerified = true.
 * - Trusted devices are refused (they would skip the TOTP step), 2FA cannot be disabled and
 *   backup codes / email OTP are not exposed (see AUTH_ROUTES in routes.ts).
 */

export const AUTH_BASE_PATH = '/auth';
export const TOTP_VERIFY_PATH = '/two-factor/verify-totp';
/** Header the API sets (and strips from clients) with the resolved client IP for Better Auth. */
export const CLIENT_IP_HEADER = 'x-arbio-client-ip';

/** Staff sessions last one long shift and are refreshed hourly while in use. */
export const SESSION_EXPIRES_IN_SECONDS = 12 * 60 * 60;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60;

export interface AuthOptions {
  readonly db: Db;
  readonly env: Env;
  readonly logger: Logger;
  /**
   * Server-side sign-up for provisioning (seed script, tests). The app's instance keeps it
   * off, and /auth/sign-up is not routed at all.
   */
  readonly allowSignUp?: boolean;
}

export const createAuth = ({ db, env, logger, allowSignUp = false }: AuthOptions) =>
  betterAuth({
    appName: 'Arbio Station',
    // Origin only: behind the prefix-stripping proxy (BETTER_AUTH_URL = https://host/api) the
    // API still receives /auth/*, so the path must not become Better Auth's base path.
    baseURL: new URL(env.betterAuthUrl).origin,
    basePath: AUTH_BASE_PATH,
    secret: env.betterAuthSecret,
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
    trustedOrigins: [...new Set([...env.allowedOrigins, new URL(env.publicBaseUrl).origin])],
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
            data: { ...session, mfaVerified: context?.path === TOTP_VERIFY_PATH },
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
        if (ctx.path === TOTP_VERIFY_PATH && ctx.body?.trustDevice === true) {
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
