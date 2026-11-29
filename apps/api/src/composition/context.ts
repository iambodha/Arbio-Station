import { randomUUID } from 'node:crypto';
import {
  type Actor,
  type RequestContext,
  type Scope,
  ServiceIdSchema,
  StaffRoleSchema,
  type TenantId,
} from '@arbio-station/contracts';
import type { Response } from 'express';
import { scopesFor } from '../policy/index.js';
import type { Principal, ScopesFor } from '../v1/authorize.js';

/**
 * The contract Actor of an admitted /v1 principal (tickets' legacy actor shapes → contracts).
 * Built from the credential only; null for anonymous callers and unknown service clients.
 */
export const actorOfPrincipal = (principal: Principal): Actor | null => {
  switch (principal.kind) {
    case 'anonymous':
      return null;
    case 'staff': {
      const a = principal.actor;
      return {
        kind: 'staff',
        staffId: a.staffId,
        team: a.team,
        roles: a.roles.filter((r) => StaffRoleSchema.safeParse(r).success),
        sessionId: a.sessionId || 'session',
        mfaVerified: true,
      };
    }
    case 'guest':
      return {
        kind: 'guest',
        guestId: null,
        reservationId: principal.actor.reservationId,
        sessionId: principal.actor.sessionId || 'guest-session',
        verification: 'guest_link',
      };
    case 'service': {
      // Only Station's own clients are services; any other key id gets no scopes (fail closed).
      const serviceId = ServiceIdSchema.safeParse(principal.clientId);
      return serviceId.success
        ? { kind: 'service', serviceId: serviceId.data, keyId: principal.clientId }
        : null;
    }
  }
};

/** The real role → scope matrix (policy.scopesFor, SEC-002) for the authorize(operation) hook. */
export const policyScopesFor: ScopesFor = (principal): readonly Scope[] => {
  const actor = actorOfPrincipal(principal);
  return actor ? scopesFor(actor) : [];
};

/**
 * The tenant of an admitted principal, from its credential only (ADR 0005): the staff record's
 * tenant, the guest token's claim. Service clients (Station's own servers and workers; the
 * intakeHmac verifier carries no tenant yet) run as system jobs in `systemTenantId`.
 */
export const tenantOfPrincipal = (principal: Principal, systemTenantId: TenantId): TenantId => {
  switch (principal.kind) {
    case 'staff':
    case 'guest':
      return principal.tenantId;
    case 'service':
      return systemTenantId;
    case 'anonymous':
      throw new Error('tenantOfPrincipal: anonymous callers have no tenant');
  }
};

/**
 * The RequestContext of a /v1 request behind op(): tenant and actor from the credential,
 * scopes from the same matrix the authorize hook used (`scopes`), correlation id = request id.
 */
export const requestContextOf = async (
  res: Response,
  systemTenantId: TenantId,
  scopes: ScopesFor = policyScopesFor,
): Promise<RequestContext> => {
  const principal = res.locals.principal;
  const actor = principal ? actorOfPrincipal(principal) : null;
  if (!principal || !actor) throw new Error('requestContextOf: the route admitted no actor');
  const granted = (res.locals as { scopes?: readonly Scope[] }).scopes ?? (await scopes(principal));
  return {
    tenantId: tenantOfPrincipal(principal, systemTenantId),
    actor,
    scopes: [...granted],
    correlationId: res.locals.requestId ?? randomUUID(),
  };
};
