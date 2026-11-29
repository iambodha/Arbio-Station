import {
  hasScopes,
  type RequestContext,
  type Scope,
  type Visibility,
} from '@arbio-station/contracts';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { reservations, sources, units } from '../db/evidence-schema.js';
import { EvidenceServiceError } from './errors.js';

/**
 * Who may see which evidence (D-011). Evaluated BEFORE anything is returned or handed to a model:
 * - guest (reservation-bound credential): only `guest` visibility, and only records whose every
 *   anchor lies in their own stay's chain (reservation, guest, unit, building, property, city).
 *   Records about another reservation, unit or building are never returned.
 * - every other principal needs `evidence:read` (→ guest + staff); `restricted` additionally
 *   needs `evidence:read_restricted`. `secret` is never stored as evidence (SEC-005).
 * - the agent (planner) only receives `ai_eligible` sources.
 */
export interface Audience {
  readonly tenantId: string;
  readonly visibilities: readonly Exclude<Visibility, 'secret'>[];
  readonly aiEligibleOnly: boolean;
  readonly guest: {
    readonly reservationId: string;
    readonly unitId: string | null;
    /** reservation, guest, unit, building, property, city. */
    readonly scopeIds: readonly string[];
  } | null;
}

export const requireScopes = (ctx: RequestContext, scopes: readonly Scope[]): void => {
  if (!hasScopes(ctx, scopes)) {
    throw new EvidenceServiceError('insufficient_scope', `requires ${scopes.join(', ')}`);
  }
};

/** Postgres text[] literal from ids (each id is a bound parameter). */
export const textArray = (ids: readonly string[]): SQL =>
  ids.length === 0
    ? sql`'{}'::text[]`
    : sql`ARRAY[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::text[]`;

/**
 * `base` is the scope that admits a non-guest principal: `evidence:read` for the context engine,
 * `history:read` for the history engine. Either way the audience (visibilities, restricted only
 * with `evidence:read_restricted`, agent → ai_eligible only) is the same, so history search can
 * never return more than retrieval would for the same principal.
 */
export const audienceOf = async (
  db: Db,
  ctx: RequestContext,
  base: Extract<Scope, 'evidence:read' | 'history:read'> = 'evidence:read',
): Promise<Audience> => {
  if (ctx.actor.kind === 'guest') {
    const reservationId = ctx.actor.reservationId;
    const [row] = await db
      .select({
        guestId: reservations.guestId,
        unitId: reservations.unitId,
        buildingId: units.buildingId,
        propertyId: units.propertyId,
        cityId: units.cityId,
      })
      .from(reservations)
      .innerJoin(
        units,
        and(eq(units.tenantId, reservations.tenantId), eq(units.id, reservations.unitId)),
      )
      .where(and(eq(reservations.tenantId, ctx.tenantId), eq(reservations.id, reservationId)));
    return {
      tenantId: ctx.tenantId,
      visibilities: ['guest'],
      aiEligibleOnly: false,
      guest: {
        reservationId,
        unitId: row?.unitId ?? null,
        // An unknown reservation gets an empty scope: it sees nothing.
        scopeIds: row
          ? [
              reservationId,
              ...(row.guestId ? [row.guestId] : []),
              row.unitId,
              row.buildingId,
              row.propertyId,
              row.cityId,
            ]
          : [],
      },
    };
  }
  requireScopes(ctx, [base]);
  return {
    tenantId: ctx.tenantId,
    visibilities: hasScopes(ctx, ['evidence:read_restricted'])
      ? ['guest', 'staff', 'restricted']
      : ['guest', 'staff'],
    aiEligibleOnly: ctx.actor.kind === 'agent',
    guest: null,
  };
};

/**
 * SQL predicate for a table with visibility / ai_eligible / reservation_id / unit_ids /
 * anchor_ids columns (`sources` or `evidence`), aliased by `t`.
 */
export const visibilityFilter = (
  audience: Audience,
  t: {
    readonly tenantId: unknown;
    readonly visibility: unknown;
    readonly aiEligible: unknown;
    readonly reservationId: unknown;
    readonly unitIds: unknown;
    readonly anchorIds: unknown;
  },
): SQL => {
  const parts: SQL[] = [
    sql`${t.tenantId} = ${audience.tenantId}`,
    sql`${t.visibility} in (${sql.join(
      audience.visibilities.map((v) => sql`${v}`),
      sql`, `,
    )})`,
  ];
  if (audience.aiEligibleOnly) parts.push(sql`${t.aiEligible} = true`);
  if (audience.guest) {
    const g = audience.guest;
    parts.push(sql`(${t.reservationId} is null or ${t.reservationId} = ${g.reservationId})`);
    parts.push(
      g.unitId
        ? sql`(cardinality(${t.unitIds}) = 0 or ${g.unitId} = any(${t.unitIds}))`
        : sql`cardinality(${t.unitIds}) = 0`,
    );
    // Every id the record relates to must be inside the guest's own chain: a record about a
    // sibling building shares the city with the guest, but its building id is not in scope.
    parts.push(sql`${t.anchorIds} <@ ${textArray(g.scopeIds)}`);
  }
  return sql.join(parts, sql` and `);
};

/**
 * THE source predicate shared by context retrieval and history search (D-011, D-012): the
 * `sources` row (joined by every reader) is visible to the audience (visibility, ai_eligible,
 * guest scope), not superseded and already in effect at `at`. A source past its
 * `effective_until` is still returned but ranked and flagged as possibly outdated
 * (`sourceExpired`).
 */
export const sourceAccessFilter = (audience: Audience, at: Date): SQL =>
  sql.join(
    [
      visibilityFilter(audience, sources),
      sql`${sources.freshnessState} <> 'superseded'`,
      sql`${sources.supersededBy} is null`,
      sql`(${sources.effectiveFrom} is null or ${sources.effectiveFrom} <= ${at.toISOString()}::timestamptz)`,
    ],
    sql` and `,
  );

/** The joined source is no longer in effect at `at`. */
export const sourceExpired = (at: Date): SQL<boolean> =>
  sql<boolean>`(${sources.effectiveUntil} is not null and ${sources.effectiveUntil} <= ${at.toISOString()}::timestamptz)`;
