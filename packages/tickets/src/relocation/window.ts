import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import type { RelocationCandidate } from '../domain/priority.js';
import { addMinutes, fromLocal, iso, maxDate, toLocal } from '../shared/time.js';
import {
  type ReplacementTier,
  replacementTierOf,
  sleepingPlaces,
  tierRank,
} from './replacement.js';

/**
 * A free unit for the rest of a stay, found with the HOW_WE_WORK §10 rules:
 * - order: same building and same type → same building, equal or better → same property → city;
 * - it must fit the guests, the beds and the pets of the reservation;
 * - "remaining nights" rule (see docs/specs/STATUS-lane-B.md): the unit must become empty within
 *   `startWithinHours` (now if it is empty already, else when its current guest checks out) and
 *   stay free until the guest's check-out. The move itself happens at the unit's check-in time
 *   on that day (after the departure cleaning), or now when the unit is empty already.
 */
export interface RelocationOption {
  readonly candidate: RelocationCandidate;
  /** When the unit becomes empty (now when it is empty already). */
  readonly vacantFrom: Date;
  /** Reservations in the unit until vacantFrom (resource ids only). */
  readonly blockingReservationIds: readonly string[];
  readonly sleeps: number;
  readonly buildingId: string;
}

export interface RelocationSearch {
  readonly reservation: ReservationRecord;
  readonly now: Date;
  /** End of the window: the guest's check-out. */
  readonly until: Date;
  readonly startWithinHours: number;
  readonly avoidBuildingIds?: readonly string[];
  /** Widest tier considered. Priority uses same_property ("same building, then same property"). */
  readonly maxTier?: ReplacementTier;
}

const downgradeOf = (
  origin: { readonly bedrooms: number; readonly sleeps: number },
  target: { readonly bedrooms: number; readonly sleeps: number },
): string | null => {
  const notes: string[] = [];
  if (target.bedrooms < origin.bedrooms) {
    notes.push(`${target.bedrooms} bedroom(s) instead of ${origin.bedrooms}`);
  }
  if (target.sleeps < origin.sleeps) {
    notes.push(`sleeps ${target.sleeps} instead of ${origin.sleeps}`);
  }
  return notes.length > 0 ? notes.join('; ') : null;
};

export const findRelocationOptions = (
  data: ArbioDataSource,
  input: RelocationSearch,
): readonly RelocationOption[] => {
  const { reservation, now, until } = input;
  const origin = data.resolveUnit(reservation.unitResourceId);
  if (!origin || until.getTime() <= now.getTime()) return [];
  const guests = reservation.guest.composition.numberOfGuests;
  const pets = reservation.guest.composition.pets;
  const avoid = new Set(input.avoidBuildingIds ?? []);
  const maxRank = tierRank(input.maxTier ?? 'same_city');
  const latestStart = addMinutes(now, input.startWithinHours * 60);
  const others = (unitId: string, from: Date, to: Date) =>
    data
      .reservationsOverlapping(unitId, from, to)
      .filter((r) => r.resourceId !== reservation.resourceId);

  const out: RelocationOption[] = [];
  for (const unit of data.unitsInCity(origin.cityName)) {
    const tier = replacementTierOf(data, origin.unit.resourceId, unit.resourceId);
    const resolved = data.resolveUnit(unit.resourceId);
    if (!tier || !resolved || tierRank(tier) > maxRank) continue;
    if (avoid.has(resolved.building.resourceId)) continue;
    const sleeps = sleepingPlaces(unit);
    if (unit.maxOccupancy < guests || sleeps < guests || unit.maxPetsAllowed < pets) continue;
    const blockers = others(unit.resourceId, now, until);
    const vacantFrom = blockers.reduce(
      (latest, r) => maxDate(latest, data.reservationTimes(r).checkOutAt),
      now,
    );
    if (vacantFrom.getTime() > latestStart.getTime()) continue;
    if (others(unit.resourceId, vacantFrom, until).length > 0) continue;
    const tz = resolved.timeZone;
    const moveInAt =
      blockers.length === 0
        ? now
        : maxDate(vacantFrom, fromLocal(toLocal(vacantFrom, tz).date, resolved.checkInTime, tz));
    if (moveInAt.getTime() >= until.getTime()) continue;
    const downgradeNote = downgradeOf(
      { bedrooms: origin.unit.bedrooms, sleeps: sleepingPlaces(origin.unit) },
      { bedrooms: unit.bedrooms, sleeps },
    );
    out.push({
      candidate: {
        unitId: unit.resourceId,
        name: unit.profile.name,
        tier,
        from: iso(moveInAt),
        to: iso(until),
        downgrade: downgradeNote !== null,
        downgradeNote,
      },
      vacantFrom,
      blockingReservationIds: blockers.map((r) => r.resourceId).sort(),
      sleeps,
      buildingId: resolved.building.resourceId,
    });
  }
  return out.sort(
    (a, b) =>
      tierRank(a.candidate.tier) - tierRank(b.candidate.tier) ||
      new Date(a.candidate.from).getTime() - new Date(b.candidate.from).getTime() ||
      a.candidate.name.localeCompare(b.candidate.name),
  );
};
