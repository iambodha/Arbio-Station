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
 * The RequestContext of a /v1 request behind op(): tenant (single-tenant deployment, see
 * composition/operations.ts), actor from the credential, scopes from the same matrix the
 * authorize hook used (`scopes`), correlation id = request id.
 */
export const requestContextOf = async (
  res: Response,
  tenantId: TenantId,
  scopes: ScopesFor = policyScopesFor,
): Promise<RequestContext> => {
  const principal = res.locals.principal;
  const actor = principal ? actorOfPrincipal(principal) : null;
  if (!principal || !actor) throw new Error('requestContextOf: the route admitted no actor');
  return {
    tenantId,
    actor,
    scopes: [...(await scopes(principal))],
    correlationId: res.locals.requestId ?? randomUUID(),
  };
};
