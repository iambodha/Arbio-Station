import {
  type OperationDef,
  SCOPES,
  type Scope,
  STAFF_SESSION_COOKIE,
  type TenantId,
} from '@arbio-station/contracts';
import type { StaffActor } from '@arbio-station/tickets';
import type { Request, Response } from 'express';
import type { Auth } from '../auth/better-auth.js';
import { authenticateGuest, type GuestTokens, guestBearerOf } from '../auth/guest-token.js';
import { authenticateStaff } from '../auth/staff.js';
import type { GuestActor } from '../context.js';
import { ApiError, ProblemError } from '../errors.js';
import { headerOf } from '../http/request.js';

/**
 * Who is calling a /v1 operation, once authorize() admitted them. Staff and guest principals
 * carry the tenant of their credential (staff record / guest token claim): the only source of
 * a request's tenant (ADR 0005).
 */
export type Principal =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'staff'; readonly actor: StaffActor; readonly tenantId: TenantId }
  | { readonly kind: 'guest'; readonly actor: GuestActor; readonly tenantId: TenantId }
  /** A Station server or external system authenticated by the intake HMAC (v1). */
  | { readonly kind: 'service'; readonly clientId: string };

/** Role → scope matrix (SEC-002). Owned by the policy workstream (W3a). */
export type ScopesFor = (principal: Principal) => readonly Scope[] | Promise<readonly Scope[]>;

/**
 * Verifies a service/intake credential (intakeHmac v1: X-Arbio-Key-Id + signature over
 * timestamp, method, path+query and body hash). Returns the client id, or null when the request
 * carries no service credential; throws a 401 ProblemError for a bad one. Not written yet:
 * without one, every intake operation is refused (fail closed).
 */
export type ServiceVerifier = (req: Request, operation: OperationDef) => Promise<string | null>;

export interface AuthorizeDeps {
  readonly auth: Auth;
  readonly guestTokens: GuestTokens;
  /** Default: PASS_THROUGH_SCOPES_FOR (every scope for an authenticated principal). */
  readonly scopesFor?: ScopesFor;
  readonly verifyService?: ServiceVerifier;
}

/** The single authorization hook of /v1: op() calls it before any handler runs. */
export type Authorizer = (
  operation: OperationDef,
  req: Request,
  res: Response,
) => Promise<Principal>;

/**
 * PASS-THROUGH until the policy engine's matrix lands (W3a replaces it via AppDeps.authorization):
 * any principal that passed the audience check holds every scope. The audience check below is
 * what actually denies today.
 */
export const PASS_THROUGH_SCOPES_FOR: ScopesFor = () => SCOPES;

/**
 * The staffSession cookie (contract STAFF_SESSION_COOKIE, "__Secure-" in production). The
 * twoFactorChallenge cookie is deliberately not a session: only verifyTotp (Better Auth) reads it.
 */
const SESSION_COOKIE_NAMES = new Set([STAFF_SESSION_COOKIE, `__Secure-${STAFF_SESSION_COOKIE}`]);

const hasSessionCookie = (cookie: string): boolean =>
  cookie.split(';').some((pair) => {
    const eq = pair.indexOf('=');
    return eq > 0 && SESSION_COOKIE_NAMES.has(pair.slice(0, eq).trim());
  });

const staff = async (deps: AuthorizeDeps, req: Request, res: Response): Promise<Principal> => ({
  kind: 'staff',
  ...(await authenticateStaff(req, res, deps.auth)),
});

/** A guest token without a tenant claim (issued before it existed) is refused: fail closed. */
const guest = async (deps: AuthorizeDeps, req: Request, res: Response): Promise<Principal> => {
  const { actor, tenantId } = await authenticateGuest(req, res, deps.guestTokens);
  if (!tenantId) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest link has no tenant');
  return { kind: 'guest', actor, tenantId };
};

const service = async (deps: AuthorizeDeps, req: Request, operation: OperationDef) => {
  const clientId = (await deps.verifyService?.(req, operation)) ?? null;
  return clientId === null ? null : ({ kind: 'service', clientId } as const);
};

/** Resolves and checks the caller of an operation against its audience (x-audience). */
const authenticate = async (
  deps: AuthorizeDeps,
  operation: OperationDef,
  req: Request,
  res: Response,
): Promise<Principal> => {
  switch (operation.audience) {
    case 'public':
      return { kind: 'anonymous' };
    case 'staff':
      // The 2FA bootstrap steps (x-mfa-required: false) are checked by Better Auth itself:
      // verifyTotp accepts the twoFactorChallenge cookie OR the pre-enrolment staffSession.
      if (operation.mfaRequired === false) return { kind: 'anonymous' };
      return staff(deps, req, res);
    case 'guest':
      return guest(deps, req, res);
    case 'participant': {
      if (guestBearerOf(req)) return guest(deps, req, res);
      if (hasSessionCookie(headerOf(req, 'cookie') ?? '')) return staff(deps, req, res);
      const caller = await service(deps, req, operation);
      if (caller) return caller;
      throw new ProblemError('unauthenticated', 401, 'Sign in, a guest token or a signed request');
    }
    case 'service':
    case 'intake': {
      const caller = await service(deps, req, operation);
      if (caller) return caller;
      throw new ProblemError(
        'signature_missing',
        401,
        'A signed request (intakeHmac v1) is required',
      );
    }
  }
};

/**
 * authorize(operation): the audience decides which credential is required (default deny: a
 * staff operation without a 2FA-verified session is 401/403, a guest one without a valid guest
 * token 401, an intake one without a verified signature 401), then every `x-required-scopes`
 * entry must be granted by scopesFor(principal) → otherwise 403 insufficient_scope.
 */
export const createAuthorizer = (deps: AuthorizeDeps): Authorizer => {
  const scopesFor = deps.scopesFor ?? PASS_THROUGH_SCOPES_FOR;
  return async (operation, req, res) => {
    const principal = await authenticate(deps, operation, req, res);
    if (operation.scopes.length > 0) {
      const scopes = await scopesFor(principal);
      (res.locals as { scopes?: readonly Scope[] }).scopes = scopes;
      const granted = new Set(scopes);
      const missing = operation.scopes.filter((s) => !granted.has(s));
      if (missing.length > 0) {
        throw new ProblemError('insufficient_scope', 403, `Missing scope: ${missing.join(', ')}`);
      }
    }
    return principal;
  };
};
