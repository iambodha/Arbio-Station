import { randomUUID } from 'node:crypto';
import {
  type Actor,
  CorrelationIdSchema,
  GuestIdSchema,
  type GuestVerification,
  type RequestContext,
} from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { reservations } from '../db/evidence-schema.js';
import { scopesFor } from '../policy/index.js';
import { GuestError } from './errors.js';

/** A guest credential the platform already verified (signature, expiry, revocation). */
export interface GuestCredential {
  readonly reservationId: string;
  /** The link id (jti): the guest's session id in audit records. */
  readonly sessionId: string;
  /**
   * Tenant claim of the credential, when it carries one. Today's guest JWT does not (see the W6
   * report, requests): the tenant is then the one tenant that holds the reservation, and an
   * ambiguous reservation id is refused rather than guessed.
   */
  readonly tenantId?: string;
  readonly verification?: GuestVerification;
}

/** How long after check-out a guest can still read their stay (same grace as the guest link). */
export const STAY_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Binds a verified guest credential to tenant + reservation + stay window (G-002) and builds the
 * RequestContext every guest service call takes. Fails closed:
 * - unknown reservation, or one id held by several tenants without a tenant claim → 401 invalid;
 * - cancelled booking → 401 invalid; after check-out + 24 h → 401 expired.
 * The context only ever names the credential's own reservation, so every later read is filtered
 * by it (guest A can never address guest B).
 */
export const resolveGuestContext = async (
  db: Db,
  credential: GuestCredential,
  options: { readonly now: Date; readonly correlationId?: string },
): Promise<RequestContext> => {
  const rows = await db
    .select({
      tenantId: reservations.tenantId,
      guestId: reservations.guestId,
      lifecycleState: reservations.lifecycleState,
      checkOutAt: reservations.checkOutAt,
    })
    .from(reservations)
    .where(
      credential.tenantId
        ? and(
            eq(reservations.tenantId, credential.tenantId),
            eq(reservations.id, credential.reservationId),
          )
        : eq(reservations.id, credential.reservationId),
    )
    .limit(2);
  const [row] = rows;
  if (!row || rows.length !== 1) {
    throw new GuestError('guest_token_invalid', 401, 'This guest link is not valid');
  }
  if (row.lifecycleState === 'cancelled') {
    throw new GuestError('guest_token_invalid', 401, 'This booking was cancelled');
  }
  if (options.now.getTime() > row.checkOutAt.getTime() + STAY_GRACE_MS) {
    throw new GuestError('guest_token_expired', 401, 'This stay has ended');
  }
  const actor = {
    kind: 'guest',
    guestId: GuestIdSchema.safeParse(row.guestId).data ?? null,
    reservationId: credential.reservationId,
    sessionId: credential.sessionId,
    verification: credential.verification ?? 'guest_link',
  } satisfies Actor;
  const correlationId =
    CorrelationIdSchema.safeParse(options.correlationId).data ?? randomUUID().replace(/-/g, '');
  return {
    tenantId: row.tenantId as RequestContext['tenantId'],
    actor,
    scopes: scopesFor(actor),
    correlationId,
  };
};

/** The guest actor of a context, or 403 (guest operations never run as anyone else). */
export const guestOf = (ctx: RequestContext) => {
  if (ctx.actor.kind !== 'guest')
    throw new GuestError('forbidden', 403, 'Guest credential required');
  return ctx.actor;
};

/** Scope check for guest operations (403 insufficient_scope). */
export const requireGuestScope = (ctx: RequestContext, scope: RequestContext['scopes'][number]) => {
  const actor = guestOf(ctx);
  if (!ctx.scopes.includes(scope)) {
    throw new GuestError('insufficient_scope', 403, `Missing scope: ${scope}`);
  }
  return actor;
};
