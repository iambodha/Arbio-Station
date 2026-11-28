import { type CoreConfig, defaultConfig } from '../config/index.js';
import { availabilityAt } from '../core/availability.js';
import type { TeamId } from '../domain/enums.js';
import { addDays, fromLocal, toLocal } from '../shared/time.js';
import type {
  ArbioPack,
  CheckInStep,
  HouseRules,
  PropertyLayerRecord,
  ReservationRecord,
} from './schemas.js';
import type {
  ArbioDataSource,
  ReservationTimes,
  ResolvedUnit,
  StayInWindow,
  TeamAvailability,
} from './source.js';

const INACTIVE_STATES = new Set(['cancelled', 'expired', 'no_show']);

export const isActiveReservation = (r: ReservationRecord): boolean =>
  !INACTIVE_STATES.has(r.lifecycleState);

const groupBy = <T>(items: readonly T[], key: (t: T) => string | null | undefined) => {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === null || k === undefined) continue;
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
};

/** First non-empty value walking from the most specific layer outwards. */
const inherit = <T>(values: readonly (T | null | undefined)[]): T | undefined => {
  for (const v of values) if (v !== null && v !== undefined) return v;
  return undefined;
};

/** Shallow merge where the more specific layer wins and nulls never override. */
const mergeHouseRules = (layers: readonly (HouseRules | null | undefined)[]): HouseRules => {
  const out: Record<string, unknown> = {};
  for (const layer of [...layers].reverse()) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) if (v !== null && v !== undefined) out[k] = v;
  }
  return out as HouseRules;
};

const mergeCheckInSteps = (layersMostSpecificFirst: readonly (readonly CheckInStep[])[]) => {
  const byAccessPoint = new Map<string, CheckInStep[]>();
  for (const steps of layersMostSpecificFirst) {
    const seenHere = new Set<string>();
    for (const step of steps) {
      if (byAccessPoint.has(step.accessPoint) && !seenHere.has(step.accessPoint)) continue;
      seenHere.add(step.accessPoint);
      const list = byAccessPoint.get(step.accessPoint) ?? [];
      list.push(step);
      byAccessPoint.set(step.accessPoint, list);
    }
  }
  return [...byAccessPoint.values()].flat().sort((a, b) => a.order - b.order);
};

/**
 * Builds the in-memory ArbioDataSource with indexes over the validated pack.
 * Pure: no I/O. Use loadArbioDataSource() to read the pack from disk.
 */
export const createArbioDataSource = (
  pack: ArbioPack,
  config: CoreConfig = defaultConfig,
): ArbioDataSource => {
  const unitsById = new Map(pack.units.map((u) => [u.resourceId, u]));
  const layersById = new Map(pack.propertyLayers.map((l) => [l.resourceId, l]));
  const layersByPmsId = new Map(pack.propertyLayers.map((l) => [l.pmsId, l]));
  const reservationsById = new Map(pack.reservations.map((r) => [r.resourceId, r]));
  const reservationsByUnit = groupBy(pack.reservations, (r) => r.unitResourceId);
  const jobsByUnit = groupBy(pack.jobs, (j) => j.unitResourceId);
  const jobsByReservation = groupBy(pack.jobs, (j) => j.reservationResourceId);
  const locksById = new Map(pack.smartLocks.devices.map((d) => [d.resourceId, d]));
  const codesByReservation = groupBy(pack.smartLocks.accessCodes, (c) => c.reservationResourceId);
  const conversationsById = new Map(pack.conversations.map((c) => [c.id, c]));
  const conversationsByReservation = groupBy(pack.conversations, (c) => c.reservationResourceId);
  const peopleByName = new Map(pack.people.map((p) => [p.name, p]));
  const knowledgeByResource = new Map<string, ArbioPack['knowledge'][number][]>();
  for (const k of pack.knowledge) {
    for (const link of k.links) {
      const list = knowledgeByResource.get(link.resourceId) ?? [];
      list.push(k);
      knowledgeByResource.set(link.resourceId, list);
    }
  }
  const situationsById = new Map(pack.situations.map((s) => [s.id, s]));

  const layerChain = (unitId: string) => {
    const unit = unitsById.get(unitId);
    if (!unit) return undefined;
    const building = layersByPmsId.get(unit.parent);
    const property = building?.parent ? layersByPmsId.get(building.parent) : undefined;
    const city = property?.parent ? layersByPmsId.get(property.parent) : undefined;
    if (!building || !property || !city) return undefined;
    return { unit, building, property, city };
  };

  const resolved = new Map<string, ResolvedUnit>();
  const resolveUnit = (unitId: string): ResolvedUnit | undefined => {
    const cached = resolved.get(unitId);
    if (cached) return cached;
    const chain = layerChain(unitId);
    if (!chain) return undefined;
    const { unit, building, property, city } = chain;
    const outer: readonly PropertyLayerRecord[] = [building, property, city];
    const country = city.country === 'AT' ? 'AT' : 'DE';
    const region = config.regions[country];
    const houseRules = mergeHouseRules([unit.houseRules, ...outer.map((l) => l.houseRules)]);
    const checkInSteps = mergeCheckInSteps([
      unit.accessInfo?.checkInSteps ?? [],
      ...outer.map((l) => l.accessInfo?.checkInSteps ?? []),
    ]);
    const pointOfContacts =
      inherit(
        [unit.pointOfContacts, ...outer.map((l) => l.pointOfContacts)].map((p) =>
          p && p.length > 0 ? p : undefined,
        ),
      ) ?? [];
    const contactsOfType = (type: string) =>
      inherit(
        [unit.pointOfContacts, ...outer.map((l) => l.pointOfContacts)].map((list) =>
          list?.find((c) => c.type === type),
        ),
      ) ?? null;
    const result: ResolvedUnit = {
      unit,
      building,
      property,
      city,
      name: unit.profile.name,
      cityName: city.city ?? property.profile?.address?.city ?? 'unknown',
      region,
      timeZone: region.timeZone,
      houseRules,
      checkInTime: houseRules.checkInTime ?? '15:00',
      checkOutTime: houseRules.checkOutTime ?? '11:00',
      checkInSteps,
      operationalNotes: [unit, ...outer]
        .map((l) => ({ layerId: l.resourceId, text: l.operationalInfo?.notes ?? '' }))
        .filter((n) => n.text.length > 0),
      pointOfContacts,
      propertyOwner: contactsOfType('owner'),
      buildingManagement: contactsOfType('property_manager_external'),
      smartLockIds: checkInSteps
        .map((s) => s.lock?.smartLockResourceId)
        .filter((id): id is string => typeof id === 'string'),
    };
    resolved.set(unitId, result);
    return result;
  };

  const timeZoneOfUnit = (unitId: string) => resolveUnit(unitId)?.timeZone ?? 'Europe/Berlin';

  const reservationTimes = (r: ReservationRecord): ReservationTimes => {
    const tz = timeZoneOfUnit(r.unitResourceId);
    return {
      checkInAt: fromLocal(r.arrivalDate, r.checkInTime, tz),
      checkOutAt: fromLocal(r.departureDate, r.checkOutTime, tz),
    };
  };

  const reservationsOverlapping = (unitId: string, from: Date, to: Date) =>
    (reservationsByUnit.get(unitId) ?? []).filter((r) => {
      if (!isActiveReservation(r)) return false;
      const t = reservationTimes(r);
      return t.checkInAt.getTime() < to.getTime() && from.getTime() < t.checkOutAt.getTime();
    });

  const unitsInBuilding = (buildingId: string) => {
    const building = layersById.get(buildingId);
    if (!building) return [];
    return pack.units.filter((u) => u.parent === building.pmsId);
  };

  const activeAndUpcoming = (
    target: { readonly unitId: string } | { readonly buildingId: string },
    from: Date,
    to: Date,
  ): StayInWindow[] => {
    const unitIds =
      'unitId' in target
        ? [target.unitId]
        : unitsInBuilding(target.buildingId).map((u) => u.resourceId);
    return unitIds
      .flatMap((id) => reservationsOverlapping(id, from, to))
      .map((reservation) => {
        const times = reservationTimes(reservation);
        const relation =
          times.checkInAt.getTime() <= from.getTime()
            ? ('in_stay' as const)
            : ('arriving' as const);
        return { reservation, relation, times };
      })
      .sort((a, b) => a.times.checkInAt.getTime() - b.times.checkInAt.getTime());
  };

  const teamAvailability = (team: TeamId, at: Date): TeamAvailability =>
    availabilityAt(config.teams[team], at);

  return {
    snapshotAt: new Date(pack.meta.snapshotAt),

    unit: (id) => unitsById.get(id),
    units: () => pack.units,
    layer: (id) => layersById.get(id),
    resolveUnit,
    buildingIdOf: (unitId) => layerChain(unitId)?.building.resourceId,
    propertyIdOf: (unitId) => layerChain(unitId)?.property.resourceId,
    unitsInBuilding,
    unitsInCity: (cityName) =>
      pack.units.filter((u) => resolveUnit(u.resourceId)?.cityName === cityName),
    shareBuilding: (a, b) => {
      const ba = layerChain(a)?.building.resourceId;
      return ba !== undefined && ba === layerChain(b)?.building.resourceId;
    },

    reservation: (id) => reservationsById.get(id),
    reservationsForUnit: (unitId) => reservationsByUnit.get(unitId) ?? [],
    reservationsOverlapping,
    activeAndUpcoming,
    arrivalsOn: (unitId, date) =>
      (reservationsByUnit.get(unitId) ?? []).filter(
        (r) => isActiveReservation(r) && r.arrivalDate === date,
      ),
    reservationTimes,

    people: () => pack.people,
    personByName: (name) => peopleByName.get(name),
    teamAvailability,
    isTeamAvailable: (team, at, opts) => {
      const mode = teamAvailability(team, at);
      return mode === 'regular' || (opts?.includeOnCall === true && mode === 'on_call');
    },

    jobs: () => pack.jobs,
    jobsForUnit: (unitId) => jobsByUnit.get(unitId) ?? [],
    jobsForReservation: (id) => jobsByReservation.get(id) ?? [],

    smartLocks: () => pack.smartLocks.devices,
    smartLock: (id) => locksById.get(id),
    unitIdsForLock: (lockId) =>
      pack.units
        .filter((u) => resolveUnit(u.resourceId)?.smartLockIds.includes(lockId))
        .map((u) => u.resourceId),
    accessCodesForReservation: (id) => codesByReservation.get(id) ?? [],

    knowledgeLinkedTo: (id) => knowledgeByResource.get(id) ?? [],
    knowledgeForUnit: (unitId) => {
      const chain = layerChain(unitId);
      if (!chain) return [];
      const ids = [
        unitId,
        chain.building.resourceId,
        chain.property.resourceId,
        chain.city.resourceId,
      ];
      const unique = new Map(
        ids.flatMap((id) => knowledgeByResource.get(id) ?? []).map((k) => [k.resourceId, k]),
      );
      return [...unique.values()];
    },

    conversation: (id) => conversationsById.get(id),
    conversationsForReservation: (id) => conversationsByReservation.get(id) ?? [],

    emails: () => pack.emails,
    situations: () => pack.situations,
    situation: (id) => situationsById.get(id),
  };
};

/** Local date of an instant in a unit's zone, e.g. for "arrivals today". */
export const localDateForUnit = (data: ArbioDataSource, unitId: string, at: Date): string =>
  toLocal(at, data.resolveUnit(unitId)?.timeZone ?? 'Europe/Berlin').date;

export const nextLocalDate = addDays;
