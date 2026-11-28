import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { properties, reservations, units } from '../db/evidence-schema.js';

/**
 * The chain of a node, most specific first: reservation → [reservation, unit, building, property,
 * city], unit → [unit, building, property, city], building/property/city → [node, ...ancestors].
 * Unknown ids return just themselves.
 */
export const chainOf = async (db: Db, tenantId: string, id: string): Promise<string[]> => {
  if (id.startsWith('rsv-')) {
    const [r] = await db
      .select({ unitId: reservations.unitId })
      .from(reservations)
      .where(and(eq(reservations.tenantId, tenantId), eq(reservations.id, id)));
    return r ? [id, ...(await chainOf(db, tenantId, r.unitId))] : [id];
  }
  if (id.startsWith('unt-')) {
    const [u] = await db
      .select({ b: units.buildingId, p: units.propertyId, c: units.cityId })
      .from(units)
      .where(and(eq(units.tenantId, tenantId), eq(units.id, id)));
    return u ? [id, u.b, u.p, u.c] : [id];
  }
  const out = [id];
  let current: string | null = id;
  for (let depth = 0; current && depth < 4; depth++) {
    const [p]: { parentId: string | null }[] = await db
      .select({ parentId: properties.parentId })
      .from(properties)
      .where(and(eq(properties.tenantId, tenantId), eq(properties.id, current)));
    current = p?.parentId ?? null;
    if (current) out.push(current);
  }
  return out;
};
