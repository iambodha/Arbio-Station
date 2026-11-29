import { createHash, randomBytes } from 'node:crypto';
import { type Clock, type TeamId, TeamIdSchema } from '@arbio-station/tickets';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../context.js';
import type { Db } from '../db/client.js';
import {
  expireEnrollmentsOf,
  getEnrollment,
  insertEnrollment,
  useEnrollment,
} from '../db/product.js';
import { account, session, twoFactor, user } from '../db/schema.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import type { Logger } from '../logging/logger.js';
import { type Auth, CLIENT_IP_HEADER, createAuth } from './better-auth.js';
import { cookieHeaderFrom, randomPassword } from './provision.js';
import { StaffIdSchema } from './staff.js';

/**
 * Staff provisioning without printed credentials (docs/product/CONTRACTS.md §2):
 * `pnpm staff:create` makes the account with an unusable random password and a one-time
 * enrolment link (24 h, only the sha256 of the token is stored). The person opens
 * /ops/enroll/<token>, sets a password, scans the TOTP QR and confirms one code; that last step
 * consumes the link and returns a 2FA-verified session.
 */

export const ENROLLMENT_TTL_MS = 24 * 60 * 60 * 1000;

export const StaffCreateSchema = z.strictObject({
  email: z.email().max(200),
  name: z.string().trim().min(1).max(200),
  team: TeamIdSchema,
  role: z.enum(['member', 'lead', 'senior']).default('member'),
});
export type StaffCreate = z.input<typeof StaffCreateSchema>;

export interface EnrollmentDeps {
  readonly db: Db;
  readonly env: Env;
  readonly logger: Logger;
  readonly clock: Clock;
}

export interface IssuedEnrollment {
  readonly url: string;
  readonly expiresAt: Date;
  readonly email: string;
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const enrollmentUrl = (env: Env, token: string): string =>
  `${env.publicBaseUrl}/ops/enroll/${token}`;

/** staffId slug from the e-mail's local part ("Lena.Hartmann+x@…" → "lena.hartmann.x"). */
const staffIdFrom = (email: string): string => {
  const local = email.split('@')[0] ?? 'staff';
  const slug = local
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return StaffIdSchema.safeParse(slug).success ? slug : 'staff';
};

const uniqueStaffId = async (db: Db, base: string): Promise<string> => {
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    const [taken] = await db.select({ id: user.id }).from(user).where(eq(user.staffId, candidate));
    if (!taken) return candidate;
  }
  throw new Error('no free staff id');
};

const issue = async (deps: EnrollmentDeps, userId: string, email: string) => {
  const now = deps.clock.now();
  await expireEnrollmentsOf(deps.db, userId, now);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + ENROLLMENT_TTL_MS);
  await insertEnrollment(deps.db, {
    tokenHash: hashToken(token),
    userId,
    expiresAt,
    usedAt: null,
    createdAt: now,
  });
  return { url: enrollmentUrl(deps.env, token), expiresAt, email };
};

/** Locks out every credential of a person: random password, no TOTP, no sessions. */
const disableCredentials = async (deps: EnrollmentDeps, userId: string): Promise<void> => {
  const auth = createAuth({ db: deps.db, env: deps.env, logger: deps.logger });
  const hashed = await (await auth.$context).password.hash(randomPassword());
  await deps.db
    .update(account)
    .set({ password: hashed, updatedAt: deps.clock.now() })
    .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')));
  await deps.db.delete(twoFactor).where(eq(twoFactor.userId, userId));
  await deps.db.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId));
  await deps.db.delete(session).where(eq(session.userId, userId));
};

/** `staff:create`: the account plus its one-time enrolment link. */
export const createStaffAccount = async (
  deps: EnrollmentDeps,
  raw: StaffCreate,
): Promise<IssuedEnrollment> => {
  const input = StaffCreateSchema.parse(raw);
  const email = input.email.toLowerCase();
  const [existing] = await deps.db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw new ApiError(409, 'CONFLICT', 'A staff account with this e-mail exists');
  const provisioner = createAuth({
    db: deps.db,
    env: deps.env,
    logger: deps.logger,
    allowSignUp: true,
  });
  const res = await provisioner.api.signUpEmail({
    body: { email, password: randomPassword(), name: input.name },
    asResponse: true,
  });
  if (!res.ok) throw new Error(`staff account not created (HTTP ${res.status})`);
  const staffId = await uniqueStaffId(deps.db, staffIdFrom(email));
  await deps.db
    .update(user)
    .set({
      team: input.team satisfies TeamId,
      role: input.role === 'lead' ? 'lead' : 'member',
      senior: input.role === 'senior',
      staffId,
    })
    .where(eq(user.email, email));
  const [created] = await deps.db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (!created) throw new Error('staff account not found after sign-up');
  // The sign-up's random password is never shown: the person sets their own when enrolling.
  await disableCredentials(deps, created.id);
  deps.logger.info('staff account created', { staffId, team: input.team });
  return issue(deps, created.id, email);
};

/** `staff:reset`: disables the old credentials and issues a new enrolment link. */
export const resetStaffAccount = async (
  deps: EnrollmentDeps,
  rawEmail: string,
): Promise<IssuedEnrollment> => {
  const email = z.email().parse(rawEmail).toLowerCase();
  const [found] = await deps.db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (!found) throw new ApiError(404, 'NOT_FOUND', 'No staff account with this e-mail');
  await disableCredentials(deps, found.id);
  deps.logger.info('staff credentials reset', { userId: found.id });
  return issue(deps, found.id, email);
};

const TokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);
const PasswordBodySchema = z.strictObject({ password: z.string().min(12).max(128) });
const VerifyBodySchema = z.strictObject({ code: z.string().regex(/^\d{6}$/) });

/** Copies Better Auth's Set-Cookie headers onto the API response. */
const forwardCookies = (c: AppContext, res: Response): void => {
  for (const cookie of res.headers.getSetCookie()) c.header('set-cookie', cookie, { append: true });
};

/**
 * GET /enrollment/:token, POST /enrollment/:token/password, POST /enrollment/:token/verify.
 * The token is the only credential: 404 when unknown, used or expired (no difference shown).
 */
export const enrollmentRoutes = (deps: EnrollmentDeps & { readonly auth: Auth }): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  const open = async (c: AppContext) => {
    const token = TokenSchema.safeParse(c.req.param('token'));
    const row = token.success ? await getEnrollment(deps.db, hashToken(token.data)) : null;
    if (!row || row.usedAt || row.expiresAt.getTime() <= deps.clock.now().getTime()) {
      throw new ApiError(404, 'NOT_FOUND', 'This enrolment link is not valid any more');
    }
    const [person] = await deps.db.select().from(user).where(eq(user.id, row.userId));
    if (!person) throw new ApiError(404, 'NOT_FOUND', 'This enrolment link is not valid any more');
    return { row, person };
  };
  const forwardHeaders = (c: AppContext, cookie?: string) => {
    const headers = new Headers({ [CLIENT_IP_HEADER]: c.req.header(CLIENT_IP_HEADER) ?? '' });
    if (cookie !== undefined) headers.set('cookie', cookie);
    return headers;
  };

  routes.get('/:token', async (c) => {
    const { row, person } = await open(c);
    return c.json({
      email: person.email,
      name: person.name,
      expiresAt: row.expiresAt.toISOString(),
    });
  });

  routes.post('/:token/password', async (c) => {
    const { person } = await open(c);
    const body = PasswordBodySchema.parse(await c.req.json().catch(() => ({})));
    await disableCredentials(deps, person.id);
    const hashed = await (await deps.auth.$context).password.hash(body.password);
    await deps.db
      .update(account)
      .set({ password: hashed, updatedAt: deps.clock.now() })
      .where(and(eq(account.userId, person.id), eq(account.providerId, 'credential')));
    const signIn = await deps.auth.api.signInEmail({
      body: { email: person.email, password: body.password },
      headers: forwardHeaders(c),
      asResponse: true,
    });
    if (!signIn.ok) throw new ApiError(400, 'BAD_REQUEST', 'Could not start the enrolment');
    const cookie = cookieHeaderFrom(signIn);
    const enable = await deps.auth.api.enableTwoFactor({
      body: { password: body.password },
      headers: forwardHeaders(c, cookie),
      asResponse: true,
    });
    if (!enable.ok) throw new ApiError(400, 'BAD_REQUEST', 'Could not set up the authenticator');
    const { totpURI } = z.object({ totpURI: z.string() }).parse(await enable.json());
    // The (not yet 2FA-verified) session stays in an httpOnly cookie for the verify step.
    forwardCookies(c, signIn);
    return c.json({ totpUri: totpURI });
  });

  routes.post('/:token/verify', async (c) => {
    const { row, person } = await open(c);
    const body = VerifyBodySchema.parse(await c.req.json().catch(() => ({})));
    const cookie = c.req.header('cookie') ?? '';
    const current = await deps.auth.api.getSession({ headers: forwardHeaders(c, cookie) });
    if (!current || current.user.id !== person.id) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Set your password first (same browser)');
    }
    const verify = await deps.auth.api.verifyTOTP({
      body: { code: body.code },
      headers: forwardHeaders(c, cookie),
      asResponse: true,
    });
    if (!verify.ok)
      throw new ApiError(400, 'BAD_REQUEST', 'The code is not valid; try the next one');
    await useEnrollment(deps.db, row.tokenHash, deps.clock.now());
    forwardCookies(c, verify);
    deps.logger.info('staff enrolment finished', { userId: person.id });
    return c.json({ ok: true });
  });
  return routes;
};
