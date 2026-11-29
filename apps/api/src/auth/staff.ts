import type { TenantId } from '@arbio-station/contracts';
import { type StaffActor, type StaffRole, TeamIdSchema } from '@arbio-station/tickets';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { StaffIdentity } from '../context.js';
import { ApiError } from '../errors.js';
import type { Auth } from './better-auth.js';
import { tenantIdOf } from './tenant.js';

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
    tenantId: z.string().nullish(),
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
  // Fail closed: a staff record without a valid tenant is not provisioned staff.
  const tenantId = tenantIdOf(result.user.tenantId);
  return actor && tenantId
    ? { status: 'ok', userId, actor, tenantId }
    : { status: 'not_staff', userId };
};

/** Resolves the staff identity once per request (identify middleware or the first guard). */
export const staffIdentityOf = async (
  req: Request,
  res: Response,
  auth: Auth,
): Promise<StaffIdentity> => {
  const known = res.locals.staff;
  if (known) return known;
  const identity = await resolveStaffIdentity(auth, fromNodeHeaders(req.headers));
  res.locals.staff = identity;
  return identity;
};

/** Why a staff identity is refused for a 2FA-verified staff route (null when it is fine). */
export const staffDenial = (identity: StaffIdentity): ApiError | null => {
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
 * The 2FA-verified staff actor of the request and their tenant (from the staff record; sets
 * res.locals.staffActor), or throws.
 */
export const authenticateStaff = async (
  req: Request,
  res: Response,
  auth: Auth,
): Promise<{ readonly actor: StaffActor; readonly tenantId: TenantId }> => {
  const identity = await staffIdentityOf(req, res, auth);
  const denied = staffDenial(identity);
  if (denied || identity.status !== 'ok') {
    throw denied ?? new ApiError(401, 'UNAUTHENTICATED', 'Staff sign-in required');
  }
  res.locals.staffActor = identity.actor;
  return { actor: identity.actor, tenantId: identity.tenantId };
};

/**
 * Guard for every staff route: a 2FA-verified Better Auth session of a provisioned staff
 * account. Sets res.locals.staffActor = { source: 'staff', staffId, team, roles, sessionId,
 * mfaVerified: true } for the core.
 */
export const requireStaff =
  (auth: Auth): RequestHandler =>
  async (req, res, next) => {
    await authenticateStaff(req, res, auth);
    next();
  };

/** Additional guard after requireStaff: the actor must hold one of the roles. */
export const requireStaffRole =
  (...roles: readonly StaffRole[]): RequestHandler =>
  (_req, res, next) => {
    const actor = res.locals.staffActor;
    if (!actor?.roles.some((r) => roles.includes(r))) {
      throw new ApiError(403, 'FORBIDDEN', `Requires role: ${roles.join(' or ')}`);
    }
    next();
  };
