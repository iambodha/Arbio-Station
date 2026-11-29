import type { OperationDef, TenantId } from '@arbio-station/contracts';
import type { Actor, StaffActor } from '@arbio-station/tickets';
import type { Response } from 'express';
import { ApiError } from './errors.js';
import type { Idempotency } from './http/idempotency-store.js';
import type { Authorizer, Principal } from './v1/authorize.js';

export type GuestActor = Extract<Actor, { source: 'guest' }>;

/** What the identify step learned about the caller's staff session. */
export type StaffIdentity =
  | { readonly status: 'none' }
  /** Signed in with a password but the session did not pass TOTP (enrolled user). */
  | { readonly status: 'mfa_required'; readonly userId: string }
  /** Signed in, TOTP not set up yet: only the 2FA setup/verify routes work. */
  | { readonly status: 'mfa_setup_required'; readonly userId: string }
  /** 2FA-verified, but the account has no valid team / staffId / tenant (not provisioned as staff). */
  | { readonly status: 'not_staff'; readonly userId: string }
  | {
      readonly status: 'ok';
      readonly userId: string;
      readonly actor: StaffActor;
      /** From the staff record (auth_user.tenant_id): the tenant of every /v1 request. */
      readonly tenantId: TenantId;
    };

/** Request-scoped variables set by middleware (Express `res.locals`). */
export interface AppLocals {
  requestId?: string;
  staff?: StaffIdentity;
  /** Set by requireStaff: the authenticated, 2FA-verified staff actor. */
  staffActor?: StaffActor;
  /** Set by requireGuest: the guest of exactly one reservation. */
  guestActor?: GuestActor;
  /** Set by the webhook signature middleware: the exact signed body. */
  rawBody?: string;
  /** Set by op() under /v1: the contract operation being served. */
  operation?: OperationDef;
  /** Set by op() under /v1 once authorize() admitted the caller. */
  principal?: Principal;
  /** Installed by createV1Router: the authorize(operation) hook op() calls. */
  authorizer?: Authorizer;
  /** Installed by createV1Router: Idempotency-Key reservation/replay op() applies to mutations. */
  idempotency?: Idempotency;
}

declare global {
  namespace Express {
    interface Locals extends AppLocals {}
  }
}

/** The staff actor of a request behind requireStaff (throws 401 if the route forgot it). */
export const staffActorOf = (res: Response): StaffActor => {
  const actor = res.locals.staffActor;
  if (!actor) throw new ApiError(401, 'UNAUTHENTICATED', 'Staff sign-in required');
  return actor;
};

/** The guest actor of a request behind requireGuest (throws 401 if the route forgot it). */
export const guestActorOf = (res: Response): GuestActor => {
  const actor = res.locals.guestActor;
  if (!actor) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest token required');
  return actor;
};
