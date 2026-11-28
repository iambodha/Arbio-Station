import type { UnitRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import { addDays, fromLocal, toLocal } from '../shared/time.js';

export type ReplacementTier =
  | 'same_building_same_type'
  | 'same_building_equal_or_better'
  | 'same_property'
  | 'same_city';

const TIER_ORDER: readonly ReplacementTier[] = [
  'same_building_same_type',
  'same_building_equal_or_better',
  'same_property',
  'same_city',
];

export interface ReplacementCandidate {
  readonly unitId: string;
  readonly name: string;
  readonly tier: ReplacementTier;
  readonly sleeps: number;
}

const BED_PLACES: Readonly<Record<string, number>> = {
  single: 1,
  twin: 1,
  double: 2,
  queen: 2,
  king: 2,
  sofa_bed: 2,
  bunk: 2,
};

export const sleepingPlaces = (unit: UnitRecord): number =>
  unit.profile.beds.reduce((sum, b) => sum + (BED_PLACES[b.type] ?? 1), 0);

export const tierRank = (tier: ReplacementTier): number => TIER_ORDER.indexOf(tier);

/**
 * HOW_WE_WORK §10.3 tier of `unit` as a replacement for `origin`, or null when it is not a
 * candidate at all (same unit, or same building but smaller: "equal or better" is required).
 */
export const replacementTierOf = (
  data: ArbioDataSource,
  originUnitId: string,
  unitId: string,
): ReplacementTier | null => {
  if (originUnitId === unitId) return null;
  const origin = data.resolveUnit(originUnitId);
  const target = data.resolveUnit(unitId);
  if (!origin || !target || origin.cityName !== target.cityName) return null;
  const sameBuilding = target.building.resourceId === origin.building.resourceId;
  const sameType = target.unit.profile.unitType === origin.unit.profile.unitType;
  const equalOrBetter = target.unit.bedrooms >= origin.unit.bedrooms;
  if (sameBuilding) {
    if (!equalOrBetter) return null;
    return sameType ? 'same_building_same_type' : 'same_building_equal_or_better';
  }
  return target.property.resourceId === origin.property.resourceId ? 'same_property' : 'same_city';
};

/**
 * HOW_WE_WORK §10.3: same building and same type, same building and equal or better, nearby
 * (we read: same property) and the same category, anywhere in the city. It must fit the same
 * number of guests, beds and pets and be free for the whole window.
 */
export const findReplacementUnits = (
  data: ArbioDataSource,
  input: {
    readonly reservationId: string;
    readonly from: Date;
    readonly to: Date;
    /** e.g. units in a building with an open incident */
    readonly avoidBuildingIds?: readonly string[];
  },
): readonly ReplacementCandidate[] => {
  const reservation = data.reservation(input.reservationId);
  const origin = reservation ? data.resolveUnit(reservation.unitResourceId) : undefined;
  if (!reservation || !origin) return [];
  const guests = reservation.guest.composition.numberOfGuests;
  const pets = reservation.guest.composition.pets;
  const avoid = new Set(input.avoidBuildingIds ?? []);
  const out: ReplacementCandidate[] = [];
  for (const unit of data.unitsInCity(origin.cityName)) {
    if (unit.resourceId === origin.unit.resourceId) continue;
    const resolved = data.resolveUnit(unit.resourceId);
    if (!resolved || avoid.has(resolved.building.resourceId)) continue;
    // Guests, beds and pets must fit (NEEDS-lane-B §3: S06 Berger travels with a dog).
    if (unit.maxOccupancy < guests || sleepingPlaces(unit) < guests || unit.maxPetsAllowed < pets) {
      continue;
    }
    const busy = data
      .reservationsOverlapping(unit.resourceId, input.from, input.to)
      .some((r) => r.resourceId !== reservation.resourceId);
    if (busy) continue;
    const sameBuilding = resolved.building.resourceId === origin.building.resourceId;
    const sameType = unit.profile.unitType === origin.unit.profile.unitType;
    const equalOrBetter = unit.bedrooms >= origin.unit.bedrooms;
    const tier: ReplacementTier = sameBuilding
      ? sameType && equalOrBetter
        ? 'same_building_same_type'
        : 'same_building_equal_or_better'
      : resolved.property.resourceId === origin.property.resourceId
        ? 'same_property'
        : 'same_city';
    if (sameBuilding && !equalOrBetter) continue;
    out.push({
      unitId: unit.resourceId,
      name: unit.profile.name,
      tier,
      sleeps: sleepingPlaces(unit),
    });
  }
  return out.sort(
    (a, b) =>
      TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.name.localeCompare(b.name),
  );
};

export type TonightOption =
  | {
      readonly actionType: 'relocate_guest';
      readonly unitId: string;
      readonly reason: string;
      readonly candidates: readonly ReplacementCandidate[];
    }
  | {
      readonly actionType: 'book_hotel';
      readonly reason: string;
      readonly candidates: readonly [];
    };

/** First a free Arbio unit for tonight; a hotel only if none is free (HOW_WE_WORK §10). */
export const chooseTonightOption = (
  data: ArbioDataSource,
  reservationId: string,
  now: Date,
  avoidBuildingIds: readonly string[] = [],
): TonightOption => {
  const reservation = data.reservation(reservationId);
  const tz = reservation
    ? (data.resolveUnit(reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin')
    : 'Europe/Berlin';
  const tomorrow = addDays(toLocal(now, tz).date, 1);
  const to = fromLocal(tomorrow, reservation?.checkOutTime ?? '11:00', tz);
  const candidates = findReplacementUnits(data, { reservationId, from: now, to, avoidBuildingIds });
  const best = candidates[0];
  if (best) {
    return {
      actionType: 'relocate_guest',
      unitId: best.unitId,
      reason: `Free Arbio unit for tonight: ${best.name} (${best.tier.replaceAll('_', ' ')}).`,
      candidates,
    };
  }
  return {
    actionType: 'book_hotel',
    reason: 'No Arbio unit in the city fits the group and is free tonight, so a hotel is proposed.',
    candidates: [],
  };
};
