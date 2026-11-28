import { buildingOccupancySchema, type BuildingOccupancy } from '@arbio-station/voice-contracts';
import {
  addDaysToDate,
  extractBerlinDate,
  findActiveReservationForUnit,
  isReservationActiveForOccupancy,
  normalizeIsoOffsetTimestamp,
  resolveUnitHierarchyInDataset
} from './loader.js';
import type { ArbioDataset, OccupancyOptions, PropertyLayerRecord, UnitRecord } from './types.js';

const BLOCKING_JOB_PATTERN =
  /\b(quarantine|bed\s*bug|bedbug|uninhabitable|out\s*of\s*service|blocked|pest\s*control|infestation|mould\s*remediation|mold\s*remediation)\b/i;

function isUnitOccupiedDuringWindow(
  dataset: ArbioDataset,
  unitId: string,
  windowFrom: string,
  windowTo: string
): boolean {
  return dataset.reservations.some(
    (r) =>
      r.unitResourceId === unitId &&
      isReservationActiveForOccupancy(r) &&
      r.arrivalDate < windowTo &&
      r.departureDate > windowFrom
  );
}

function hasBlockingHabitabilityJob(dataset: ArbioDataset, unitId: string): boolean {
  return dataset.jobs.some((job) => {
    if (job.unitResourceId !== unitId) return false;
    const status = job.status.toLowerCase();
    if (status === 'finished' || status === 'completed' || status === 'done' || status === 'cancelled') {
      return false;
    }
    const text = `${job.name} ${job.notes ?? ''}`;
    return BLOCKING_JOB_PATTERN.test(text);
  });
}

function isUnitCompatibleForRelocation(
  dataset: ArbioDataset,
  candidate: UnitRecord,
  brokenUnitId: string,
  guestCount: number,
  pets: number
): boolean {
  if (candidate.resourceId === brokenUnitId) return false;
  if (candidate.maxOccupancy < guestCount) return false;
  if (candidate.maxPetsAllowed < pets) return false;
  if (hasBlockingHabitabilityJob(dataset, candidate.resourceId)) return false;
  return true;
}

/**
 * Evaluates building/property-complex occupancy and same-building / same-city relocation options
 * for a given unit over a date window `[from, to)`.
 *
 * Whole-complex awareness: multi-wing properties at the same managed address (e.g., Lindenhof
 * Vorderhaus + Hinterhaus under property `prp-0efd576848a5` / `7001.7101`) are evaluated as a
 * unified managed building complex, prioritizing exact same-wing free rooms first, then sibling
 * wings within the same property complex.
 */
export function getBuildingOccupancy(
  dataset: ArbioDataset,
  unitId: string,
  options?: OccupancyOptions
): BuildingOccupancy {
  const hierarchy = resolveUnitHierarchyInDataset(dataset, unitId);
  if (!hierarchy) {
    throw new Error(`Unknown unitId for occupancy evaluation: ${unitId}`);
  }

  const evaluatedAt = normalizeIsoOffsetTimestamp(options?.asOf, dataset.meta.snapshotAt);
  const asOfDate = extractBerlinDate(evaluatedAt);
  const activeReservation = findActiveReservationForUnit(dataset, hierarchy.unit.resourceId, asOfDate);

  const windowFrom = options?.from ? extractBerlinDate(options.from) : asOfDate;
  const defaultTo =
    activeReservation && activeReservation.departureDate > windowFrom
      ? activeReservation.departureDate
      : addDaysToDate(windowFrom, 2);
  const rawWindowTo = options?.to ? extractBerlinDate(options.to) : defaultTo;
  const windowTo = rawWindowTo <= windowFrom ? addDaysToDate(windowFrom, 1) : rawWindowTo;

  const guestCount = options?.guestCount ?? activeReservation?.guest.composition.numberOfGuests ?? 1;
  const pets = options?.pets ?? activeReservation?.guest.composition.pets ?? 0;

  // Find all buildings belonging to this property complex (e.g. Lindenhof Vorderhaus + Hinterhaus)
  const propertyBuildings = dataset.properties.filter(
    (p): p is Extract<PropertyLayerRecord, { layer: 'building' }> =>
      p.layer === 'building' && p.parent === hierarchy.property.pmsId
  );
  const propertyBuildingPmsIds = new Set(propertyBuildings.map((b) => b.pmsId));

  // Units in the managed building/property complex
  const complexUnits = dataset.units.filter((u) => propertyBuildingPmsIds.has(u.parent));

  // Units in the exact same wing (building) vs other wings of the same property
  const exactWingUnits = complexUnits.filter((u) => u.parent === hierarchy.building.pmsId);
  const siblingWingUnits = complexUnits.filter((u) => u.parent !== hierarchy.building.pmsId);
  const orderedComplexUnits = [...exactWingUnits, ...siblingWingUnits];

  let occupiedUnits = 0;
  const freeSameBuildingUnits: string[] = [];

  for (const candidate of orderedComplexUnits) {
    const occupied = isUnitOccupiedDuringWindow(dataset, candidate.resourceId, windowFrom, windowTo);
    if (occupied) {
      occupiedUnits += 1;
      continue;
    }
    if (isUnitCompatibleForRelocation(dataset, candidate, hierarchy.unit.resourceId, guestCount, pets)) {
      freeSameBuildingUnits.push(candidate.resourceId);
    }
  }

  // Find all units across the same city
  const cityProperties = dataset.properties.filter(
    (p): p is Extract<PropertyLayerRecord, { layer: 'property' }> =>
      p.layer === 'property' && p.parent === hierarchy.city.pmsId
  );
  const cityPropertyPmsIds = new Set(cityProperties.map((p) => p.pmsId));
  const cityBuildingPmsIds = new Set(
    dataset.properties
      .filter(
        (p): p is Extract<PropertyLayerRecord, { layer: 'building' }> =>
          p.layer === 'building' && cityPropertyPmsIds.has(p.parent)
      )
      .map((b) => b.pmsId)
  );

  const sameBuildingSet = new Set(freeSameBuildingUnits);
  const freeOtherCityUnits: string[] = [];

  for (const candidate of dataset.units) {
    if (!cityBuildingPmsIds.has(candidate.parent)) continue;
    if (sameBuildingSet.has(candidate.resourceId)) continue;
    if (candidate.resourceId === hierarchy.unit.resourceId) continue;
    if (isUnitOccupiedDuringWindow(dataset, candidate.resourceId, windowFrom, windowTo)) continue;
    if (isUnitCompatibleForRelocation(dataset, candidate, hierarchy.unit.resourceId, guestCount, pets)) {
      freeOtherCityUnits.push(candidate.resourceId);
    }
  }

  const freeSameCityUnits = [...freeSameBuildingUnits, ...freeOtherCityUnits];
  const totalUnits = complexUnits.length;
  const occupancyRate = totalUnits > 0 ? Number((occupiedUnits / totalUnits).toFixed(4)) : 0;
  const buildingFullNoRelocation = freeSameBuildingUnits.length === 0;

  const isMultiWing = propertyBuildings.length > 1;
  const complexLabel = isMultiWing
    ? `${hierarchy.propertyName} complex (${propertyBuildings.length} wings)`
    : hierarchy.propertyName;

  const reason = buildingFullNoRelocation
    ? `${complexLabel} (${occupiedUnits}/${totalUnits} units occupied ${windowFrom}..${windowTo}): 0 compatible spare units in building/complex (need ${guestCount} guest${guestCount === 1 ? '' : 's'}${pets > 0 ? `, ${pets} pet` : ''}) — cannot relocate in-building`
    : `${complexLabel} (${occupiedUnits}/${totalUnits} units occupied ${windowFrom}..${windowTo}): ${freeSameBuildingUnits.length} compatible spare unit${freeSameBuildingUnits.length === 1 ? '' : 's'} available in building/complex (${freeSameBuildingUnits.join(', ')}): relocation possible`;

  return buildingOccupancySchema.parse({
    buildingId: hierarchy.building.resourceId,
    propertyId: hierarchy.property.resourceId,
    buildingName: hierarchy.buildingName,
    city: hierarchy.city.city,
    totalUnits,
    occupiedUnits,
    freeSameBuildingUnits,
    freeSameCityUnits,
    occupancyRate,
    buildingFullNoRelocation,
    evaluatedAt,
    windowFrom,
    windowTo,
    reason: reason.slice(0, 500)
  });
}
