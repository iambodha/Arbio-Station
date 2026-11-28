import { type StaffActor, type StaffRole, TeamIdSchema } from '@arbio-station/tickets';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv, StaffIdentity } from '../context.js';
import { ApiError } from '../errors.js';
import type { Auth } from './better-auth.js';

/** staffId slugs as in STAFF_DIRECTORY, e.g. "lena.hartmann". */
export const StaffIdSchema = z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/);

/** The parts of Better Auth's getSession result we rely on, validated at the boundary. */
const SessionResultSchema = z.object({
  session: z.object({
    id: z.string().min(1),
    userId: z.string().min(1),
    mfaVerified: z.boolean().nullish(),
  }),
  user: z.object({
    id: z.string().min(1),
    twoFactorEnabled: z.boolean().nullish(),
    team: z.string().nullish(),
    role: z.string().nullish(),
    senior: z.boolean().nullish(),
    staffId: z.string().nullish(),
  }),
});
type SessionResult = z.infer<typeof SessionResultSchema>;

/** Maps a verified session to the core's staff Actor; null if the account is not staff. */
export const staffActorFromSession = (result: SessionResult): StaffActor | null => {
  const team = TeamIdSchema.safeParse(result.user.team);
  const staffId = StaffIdSchema.safeParse(result.user.staffId);
  if (!team.success || !staffId.success) return null;
  const roles: StaffRole[] = [];
  if (result.user.role === 'lead') roles.push('lead');
  if (result.user.senior === true) roles.push('senior');
  return {
    source: 'staff',
    staffId: staffId.data,
    team: team.data,
    roles,
    sessionId: result.session.id,
    mfaVerified: true,
  };
};

/** Reads the staff session from the request cookies. One DB read; never throws for clients. */
export const resolveStaffIdentity = async (
  auth: Auth,
  headers: Headers,
): Promise<StaffIdentity> => {
  const cookie = headers.get('cookie') ?? '';
  if (!cookie.includes('session_token')) return { status: 'none' };
  let raw: unknown;
  try {
    raw = await auth.api.getSession({ headers });
  } catch {
    // e.g. the session was deleted while being refreshed: treat as signed out.
    return { status: 'none' };
  }
  const parsed = SessionResultSchema.safeParse(raw);
  if (!parsed.success) return { status: 'none' };
  const result = parsed.data;
  const userId = result.user.id;
  if (result.session.mfaVerified !== true) {
    return result.user.twoFactorEnabled === true
      ? { status: 'mfa_required', userId }
      : { status: 'mfa_setup_required', userId };
  }
  const actor = staffActorFromSession(result);
  return actor ? { status: 'ok', userId, actor } : { status: 'not_staff', userId };
};

/** Resolves the staff identity once per request (identify middleware or the first guard). */
export const staffIdentityOf = async (c: AppContext, auth: Auth): Promise<StaffIdentity> => {
  const known: StaffIdentity | undefined = c.get('staff');
  if (known) return known;
  const identity = await resolveStaffIdentity(auth, c.req.raw.headers);
  c.set('staff', identity);
  return identity;
};

const denial = (identity: StaffIdentity): ApiError | null => {
  switch (identity.status) {
    case 'none':
      return new ApiError(401, 'UNAUTHENTICATED', 'Staff sign-in required');
    case 'mfa_setup_required':
      return new ApiError(
        403,
        'MFA_SETUP_REQUIRED',
        'Set up your authenticator app first (POST /auth/two-factor/enable, then verify-totp)',
      );
    case 'mfa_required':
      return new ApiError(
        403,
        'MFA_REQUIRED',
        'This session did not pass TOTP: sign in again with your authenticator code',
      );
    case 'not_staff':
      return new ApiError(403, 'NOT_STAFF', 'This account is not provisioned as staff');
    case 'ok':
      return null;
  }
};

/**
 * Guard for every staff route: a 2FA-verified Better Auth session of a provisioned staff
 * account. Sets c.var.staffActor = { source: 'staff', staffId, team, roles, sessionId,
 * mfaVerified: true } for the core.
 */
export const requireStaff =
  (auth: Auth): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const identity = await staffIdentityOf(c, auth);
    const denied = denial(identity);
    if (denied || identity.status !== 'ok') {
      throw denied ?? new ApiError(401, 'UNAUTHENTICATED', 'Staff sign-in required');
    }
    c.set('staffActor', identity.actor);
    await next();
  };

/** Additional guard after requireStaff: the actor must hold one of the roles. */
export const requireStaffRole =
  (...roles: readonly StaffRole[]): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const actor = c.get('staffActor');
    if (!actor?.roles.some((r) => roles.includes(r))) {
      throw new ApiError(403, 'FORBIDDEN', `Requires role: ${roles.join(' or ')}`);
    }
    await next();
  };
