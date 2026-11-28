import type { Actor, StaffActor } from '@arbio-station/tickets';
import type { Context } from 'hono';
import { ApiError } from './errors.js';

export type GuestActor = Extract<Actor, { source: 'guest' }>;

/** What the identify step learned about the caller's staff session. */
export type StaffIdentity =
  | { readonly status: 'none' }
  /** Signed in with a password but the session did not pass TOTP (enrolled user). */
  | { readonly status: 'mfa_required'; readonly userId: string }
  /** Signed in, TOTP not set up yet: only the 2FA setup/verify routes work. */
  | { readonly status: 'mfa_setup_required'; readonly userId: string }
  /** 2FA-verified, but the account has no valid team / staffId (not provisioned as staff). */
  | { readonly status: 'not_staff'; readonly userId: string }
  | { readonly status: 'ok'; readonly userId: string; readonly actor: StaffActor };

/** Hono environment of the API: request-scoped variables set by middleware. */
export interface AppEnv {
  Variables: {
    requestId: string;
    staff: StaffIdentity;
    /** Set by requireStaff: the authenticated, 2FA-verified staff actor. */
    staffActor: StaffActor;
    /** Set by requireGuest: the guest of exactly one reservation. */
    guestActor: GuestActor;
    /** Set by the webhook signature middleware: the exact signed body. */
    rawBody: string;
  };
}

export type AppContext = Context<AppEnv>;

/** The staff actor of a request behind requireStaff (throws 401 if the route forgot it). */
export const staffActorOf = (c: AppContext): StaffActor => {
  const actor = c.get('staffActor');
  if (!actor) throw new ApiError(401, 'UNAUTHENTICATED', 'Staff sign-in required');
  return actor;
};

/** The guest actor of a request behind requireGuest (throws 401 if the route forgot it). */
export const guestActorOf = (c: AppContext): GuestActor => {
  const actor = c.get('guestActor');
  if (!actor) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest token required');
  return actor;
};
