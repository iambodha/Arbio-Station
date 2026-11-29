import { randomUUID } from 'node:crypto';
import type { TenantId } from '@arbio-station/contracts';
import { type ArbioDataSource, type Clock, ReservationIdSchema } from '@arbio-station/tickets';
import type { Request, RequestHandler, Response } from 'express';
import { errors, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { GuestActor } from '../context.js';
import { ApiError } from '../errors.js';
import { headerOf, paramOf } from '../http/request.js';
import { PACK_TENANT_ID, tenantIdOf } from './tenant.js';

/** The core's reservation id schema (rsv- + 12 hex), re-exported for API callers. */
export { ReservationIdSchema };

/**
 * Guest access: an HS256 JWT (jose) for exactly one reservation, valid until check-out + 24 h,
 * with a random jti that becomes the guest's sessionId in the audit envelope.
 * Sent as `Authorization: Bearer <token>`, never in a URL (URLs end up in logs and referrers).
 */

export const GUEST_TOKEN_ISSUER = 'arbio-station';
export const GUEST_TOKEN_AUDIENCE = 'arbio-guest';
export const GUEST_TOKEN_GRACE_MS = 24 * 60 * 60 * 1000;

/** Check-out instant of a reservation, or undefined if unknown. */
export type CheckOutLookup = (reservationId: string) => Date | undefined;

/** Check-in times from the data pack (or any ArbioDataSource). */
export const checkInLookupFrom =
  (data: ArbioDataSource): CheckOutLookup =>
  (reservationId) => {
    const reservation = data.reservation(reservationId);
    return reservation ? data.reservationTimes(reservation).checkInAt : undefined;
  };

/** Check-out times from the data pack (or any ArbioDataSource). */
export const checkOutLookupFrom =
  (data: ArbioDataSource): CheckOutLookup =>
  (reservationId) => {
    const reservation = data.reservation(reservationId);
    return reservation ? data.reservationTimes(reservation).checkOutAt : undefined;
  };

export interface GuestTokenConfig {
  readonly secret: string;
  readonly clock: Clock;
  readonly checkOutOf: CheckOutLookup;
  /** Revocation hook for stolen links (e.g. a table of revoked jtis). Default: none revoked. */
  readonly isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Tenant of the reservations this issuer serves (claim `ten`). Default: the data pack's. */
  readonly tenantId?: TenantId;
}

export interface GuestClaims {
  readonly reservationId: string;
  readonly jti: string;
  readonly expiresAt: Date;
  /** The `ten` claim; null for tokens issued before it existed (refused by /v1: fail closed). */
  readonly tenantId: TenantId | null;
}

export interface IssuedGuestToken extends GuestClaims {
  readonly token: string;
}

export interface GuestTokens {
  /**
   * Valid until check-out + 24 h, or earlier with `maxTtlMs` (voice tokens are short-lived).
   * `notBeforeArrivalMs`: refuse when now is earlier than check-in minus this (voice: 1 day).
   */
  issue(
    reservationId: string,
    options?: {
      readonly maxTtlMs?: number;
      readonly checkInOf?: CheckOutLookup;
      readonly notBeforeArrivalMs?: number;
    },
  ): Promise<IssuedGuestToken>;
  /** Verifies signature, issuer, audience, expiry and scope; throws a 401 ApiError. */
  verify(token: string): Promise<GuestClaims>;
}

const ClaimsSchema = z.object({
  sub: ReservationIdSchema,
  jti: z.string().min(16),
  exp: z.number().int(),
  scope: z.literal('guest'),
  ten: z.unknown().optional(),
});

export const createGuestTokens = (config: GuestTokenConfig): GuestTokens => {
  const key = new TextEncoder().encode(config.secret);
  const tenantId = config.tenantId ?? PACK_TENANT_ID;
  return {
    issue: async (reservationId, options = {}) => {
      const id = ReservationIdSchema.safeParse(reservationId);
      const checkOut = id.success ? config.checkOutOf(id.data) : undefined;
      if (!id.success || !checkOut) {
        throw new ApiError(404, 'NOT_FOUND', 'Unknown reservation');
      }
      const now = config.clock.now();
      const stayEnd = checkOut.getTime() + GUEST_TOKEN_GRACE_MS;
      if (stayEnd <= now.getTime()) {
        throw new ApiError(403, 'FORBIDDEN', 'This stay has ended');
      }
      if (options.checkInOf && options.notBeforeArrivalMs !== undefined) {
        const checkIn = options.checkInOf(id.data);
        if (!checkIn || now.getTime() < checkIn.getTime() - options.notBeforeArrivalMs) {
          throw new ApiError(403, 'FORBIDDEN', 'This stay has not started yet');
        }
      }
      const expiresAt = new Date(
        options.maxTtlMs === undefined
          ? stayEnd
          : Math.min(stayEnd, now.getTime() + options.maxTtlMs),
      );
      const jti = randomUUID();
      const token = await new SignJWT({ scope: 'guest', ten: tenantId })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(GUEST_TOKEN_ISSUER)
        .setAudience(GUEST_TOKEN_AUDIENCE)
        .setSubject(id.data)
        .setJti(jti)
        .setIssuedAt(Math.floor(now.getTime() / 1000))
        .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
        .sign(key);
      return { token, reservationId: id.data, jti, expiresAt, tenantId };
    },
    verify: async (token) => {
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          issuer: GUEST_TOKEN_ISSUER,
          audience: GUEST_TOKEN_AUDIENCE,
          requiredClaims: ['sub', 'jti', 'exp'],
          currentDate: config.clock.now(),
        }));
      } catch (error) {
        if (error instanceof errors.JWTExpired) {
          throw new ApiError(401, 'GUEST_TOKEN_EXPIRED', 'Guest link expired');
        }
        throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Invalid guest token');
      }
      const claims = ClaimsSchema.safeParse(payload);
      if (!claims.success) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Invalid guest token');
      if (await config.isRevoked?.(claims.data.jti)) {
        throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest link revoked');
      }
      return {
        reservationId: claims.data.sub,
        jti: claims.data.jti,
        expiresAt: new Date(claims.data.exp * 1000),
        tenantId: tenantIdOf(claims.data.ten),
      };
    },
  };
};

/** The bearer token of a request, if it is shaped like a guest token. */
export const guestBearerOf = (req: Request): string | undefined =>
  /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(headerOf(req, 'authorization') ?? '')?.[1];

/**
 * The guest of the request's bearer token and the token's tenant claim (sets
 * res.locals.guestActor), or throws 401.
 */
export const authenticateGuest = async (
  req: Request,
  res: Response,
  tokens: GuestTokens,
): Promise<{ readonly actor: GuestActor; readonly tenantId: TenantId | null }> => {
  const token = guestBearerOf(req);
  if (!token) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest token required');
  const claims = await tokens.verify(token);
  const actor: GuestActor = {
    source: 'guest',
    reservationId: claims.reservationId,
    sessionId: claims.jti,
  };
  res.locals.guestActor = actor;
  return { actor, tenantId: claims.tenantId };
};

/**
 * Guard for /guest/*: res.locals.guestActor = { source: 'guest', reservationId, sessionId: jti }.
 * Every guest query must be filtered by that reservation (use assertOwnReservation).
 */
export const requireGuest =
  (tokens: GuestTokens): RequestHandler =>
  async (req, res, next) => {
    await authenticateGuest(req, res, tokens);
    next();
  };

/** Rejects any access to another reservation than the guest's own (403). */
export const assertOwnReservation = (res: Response, reservationId: string): GuestActor => {
  const actor = res.locals.guestActor;
  if (!actor) throw new ApiError(401, 'GUEST_TOKEN_INVALID', 'Guest token required');
  if (actor.reservationId !== reservationId) {
    throw new ApiError(403, 'FORBIDDEN_RESERVATION', 'Not your reservation');
  }
  return actor;
};

/** Route guard: the `:param` (default reservationId) must be the guest's own reservation. */
export const ownReservationParam =
  (param = 'reservationId'): RequestHandler =>
  (req, res, next) => {
    assertOwnReservation(res, paramOf(req, param));
    next();
  };
