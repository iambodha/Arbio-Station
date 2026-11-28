import { type CoreConfig, defaultConfig } from '../config/index.js';
import { isActiveReservation } from '../data/in-memory.js';
import { PaymentStateSchema, type ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource, StayInWindow } from '../data/source.js';
import type { Case } from '../domain/case.js';
import type { Command } from '../domain/commands.js';
import { SYSTEM_ACTOR } from '../domain/common.js';
import { type DomainError, domainError } from '../domain/errors.js';
import {
  type NewReservation,
  type OccupancyChange,
  OccupancyChangeSchema,
  type Reason,
} from '../domain/priority.js';
import { isTerminal } from '../domain/status.js';
import type { Job } from '../jobs/job.js';
import { err, ok, type Result } from '../shared/result.js';
import { assessPriority } from './assess.js';
import { isRepair } from './repair.js';
import { formatLocalDate, plural, reason, source } from './text.js';

/**
 * Occupancy changes on top of the read-only data pack. The pack is a snapshot; a new booking,
 * a cancellation, an extension or a relocation becomes an overlay that answers every
 * ArbioDataSource query as if the change had happened. Synthetic records carry no personal data.
 */

const fnv1a = (text: string, seed: number): number => {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
};

/** Deterministic reservation id for a booking that is not in the pack (e.g. S07 14:20). */
export const syntheticReservationId = (seed: string): string => {
  const a = fnv1a(seed, 0x811c9dc5).toString(16).padStart(8, '0');
  const b = fnv1a(seed, 0x01000193).toString(16).padStart(8, '0');
  return `rsv-${(a + b).slice(0, 12)}`;
};

/** A reservation record for a new booking: dates, unit and head count only, no names. */
export const syntheticReservationRecord = (
  r: NewReservation,
  createdAt: string,
  listingName: string,
): ReservationRecord => ({
  resourceId: r.resourceId,
  unitResourceId: r.unitId,
  channelName: r.channelName,
  listingName,
  lifecycleState: 'confirmed',
  paymentState: PaymentStateSchema.safeParse(r.paymentState).data ?? 'pending',
  reservationCreatedAt: createdAt,
  arrivalDate: r.arrivalDate,
  departureDate: r.departureDate,
  checkInTime: r.checkInTime,
  checkOutTime: r.checkOutTime,
  totalPrice: 0,
  totalPaid: 0,
  guest: {
    firstName: '',
    lastName: '',
    fullName: '',
    preferredLanguage: r.preferredLanguage,
    composition: {
      numberOfGuests: r.numberOfGuests,
      adults: r.numberOfGuests,
      children: 0,
      infants: 0,
      pets: 0,
    },
  },
  pricing: { accommodation: 0, nightlyRate: 0, currency: 'EUR' },
  operationalData: null,
  synthetic: true,
});

/** Checks a change against the data before it is applied (typed errors for the API). */
export const validateOccupancyChange = (
  data: ArbioDataSource,
  raw: unknown,
): Result<OccupancyChange, DomainError> => {
  const parsed = OccupancyChangeSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      domainError(
        'VALIDATION_FAILED',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      ),
    );
  }
  const change = parsed.data;
  if (change.kind === 'new_booking') {
    const r = change.reservation;
    if (!data.unit(r.unitId)) return err(domainError('UNKNOWN_UNIT', `No unit ${r.unitId}`));
    if (data.reservation(r.resourceId)) {
      return err(domainError('VALIDATION_FAILED', `Reservation ${r.resourceId} already exists`));
    }
    if (r.departureDate <= r.arrivalDate) {
      return err(domainError('VALIDATION_FAILED', 'departureDate must be after arrivalDate'));
    }
    return ok(change);
  }
  const existing = data.reservation(change.reservationId);
  if (!existing) {
    return err(domainError('UNKNOWN_RESERVATION', `No reservation ${change.reservationId}`));
  }
  if (change.kind === 'extension' && change.newDepartureDate <= existing.arrivalDate) {
    return err(domainError('VALIDATION_FAILED', 'newDepartureDate must be after the arrival'));
  }
  if (change.kind === 'relocation') {
    if (!data.unit(change.toUnitId)) {
      return err(domainError('UNKNOWN_UNIT', `No unit ${change.toUnitId}`));
    }
    if (change.fromDate < existing.arrivalDate || change.fromDate >= existing.departureDate) {
      return err(domainError('VALIDATION_FAILED', 'fromDate must be within the stay'));
    }
  }
  return ok(change);
};

/** Applies the changes in order; changes that do not validate against the data are skipped. */
export const applyOccupancyChanges = (
  data: ArbioDataSource,
  changes: readonly OccupancyChange[],
): ArbioDataSource => {
  const overrides = new Map<string, ReservationRecord>();
  const added = new Map<string, ReservationRecord>();
  const current = (id: string) => overrides.get(id) ?? added.get(id) ?? data.reservation(id);
  const set = (r: ReservationRecord) => {
    if (added.has(r.resourceId)) added.set(r.resourceId, r);
    else overrides.set(r.resourceId, r);
  };

  const reservation = (id: string): ReservationRecord | undefined => current(id);
  const touched = () => [...overrides.values(), ...added.values()];
  const reservationsForUnit = (unitId: string): readonly ReservationRecord[] =>
    [
      ...data.reservationsForUnit(unitId).filter((r) => !overrides.has(r.resourceId)),
      ...touched().filter((r) => r.unitResourceId === unitId),
    ].sort(
      (a, b) =>
        a.arrivalDate.localeCompare(b.arrivalDate) || a.resourceId.localeCompare(b.resourceId),
    );
  const reservationsOverlapping = (unitId: string, from: Date, to: Date) =>
    reservationsForUnit(unitId).filter((r) => {
      if (!isActiveReservation(r)) return false;
      const t = data.reservationTimes(r);
      return t.checkInAt.getTime() < to.getTime() && from.getTime() < t.checkOutAt.getTime();
    });
  const activeAndUpcoming = (
    target: { readonly unitId: string } | { readonly buildingId: string },
    from: Date,
    to: Date,
  ): StayInWindow[] => {
    const unitIds =
      'unitId' in target
        ? [target.unitId]
        : data.unitsInBuilding(target.buildingId).map((u) => u.resourceId);
    return unitIds
      .flatMap((id) => reservationsOverlapping(id, from, to))
      .map((r) => {
        const times = data.reservationTimes(r);
        const relation =
          times.checkInAt.getTime() <= from.getTime()
            ? ('in_stay' as const)
            : ('arriving' as const);
        return { reservation: r, relation, times };
      })
      .sort((a, b) => a.times.checkInAt.getTime() - b.times.checkInAt.getTime());
  };

  const overlay: ArbioDataSource = {
    snapshotAt: data.snapshotAt,
    unit: (id) => data.unit(id),
    units: () => data.units(),
    layer: (id) => data.layer(id),
    resolveUnit: (id) => data.resolveUnit(id),
    buildingIdOf: (id) => data.buildingIdOf(id),
    propertyIdOf: (id) => data.propertyIdOf(id),
    unitsInBuilding: (id) => data.unitsInBuilding(id),
    unitsInCity: (name) => data.unitsInCity(name),
    shareBuilding: (a, b) => data.shareBuilding(a, b),
    reservation,
    reservationsForUnit,
    reservationsOverlapping,
    activeAndUpcoming,
    arrivalsOn: (unitId, date) =>
      reservationsForUnit(unitId).filter((r) => isActiveReservation(r) && r.arrivalDate === date),
    reservationTimes: (r) => data.reservationTimes(r),
    people: () => data.people(),
    personByName: (name) => data.personByName(name),
    teamAvailability: (team, at) => data.teamAvailability(team, at),
    isTeamAvailable: (team, at, opts) => data.isTeamAvailable(team, at, opts),
    jobs: () => data.jobs(),
    jobsForUnit: (id) => data.jobsForUnit(id),
    jobsForReservation: (id) => data.jobsForReservation(id),
    smartLocks: () => data.smartLocks(),
    smartLock: (id) => data.smartLock(id),
    unitIdsForLock: (id) => data.unitIdsForLock(id),
    accessCodesForReservation: (id) => data.accessCodesForReservation(id),
    knowledgeLinkedTo: (id) => data.knowledgeLinkedTo(id),
    knowledgeForUnit: (id) => data.knowledgeForUnit(id),
    conversation: (id) => data.conversation(id),
    conversationsForReservation: (id) => data.conversationsForReservation(id),
    emails: () => data.emails(),
    situations: () => data.situations(),
    situation: (id) => data.situation(id),
  };

  for (const change of changes) {
    const valid = validateOccupancyChange(overlay, change);
    if (!valid.ok) continue;
    switch (change.kind) {
      case 'new_booking': {
        const r = change.reservation;
        const name = data.unit(r.unitId)?.profile.name ?? r.unitId;
        added.set(r.resourceId, syntheticReservationRecord(r, change.at, name));
        break;
      }
      case 'cancellation': {
        const r = current(change.reservationId);
        if (r) set({ ...r, lifecycleState: 'cancelled', cancelledAt: change.at });
        break;
      }
      case 'extension': {
        const r = current(change.reservationId);
        if (r) set({ ...r, departureDate: change.newDepartureDate });
        break;
      }
      case 'relocation': {
        const r = current(change.reservationId);
        if (!r) break;
        if (change.fromDate <= r.arrivalDate) {
          set({ ...r, unitResourceId: change.toUnitId });
          break;
        }
        // The stay splits: the old flat until fromDate, the rest in the new flat.
        set({ ...r, departureDate: change.fromDate });
        const continuationId = syntheticReservationId(
          `relocation:${r.resourceId}:${change.toUnitId}:${change.fromDate}`,
        );
        added.set(
          continuationId,
          syntheticReservationRecord(
            {
              resourceId: continuationId,
              unitId: change.toUnitId,
              arrivalDate: change.fromDate,
              departureDate: r.departureDate,
              checkInTime: r.checkInTime,
              checkOutTime: r.checkOutTime,
              numberOfGuests: r.guest.composition.numberOfGuests,
              channelName: r.channelName,
              paymentState: r.paymentState,
              preferredLanguage: r.guest.preferredLanguage,
            },
            change.at,
            data.unit(change.toUnitId)?.profile.name ?? change.toUnitId,
          ),
        );
        break;
      }
    }
  }
  return overlay;
};

/** Units whose occupancy the change touches (before and after). */
export const unitsTouchedBy = (change: OccupancyChange, data: ArbioDataSource): string[] => {
  if (change.kind === 'new_booking') return [change.reservation.unitId];
  const unitId = data.reservation(change.reservationId)?.unitResourceId;
  const units = unitId ? [unitId] : [];
  if (change.kind === 'relocation') units.push(change.toUnitId);
  return [...new Set(units)];
};

const unitName = (data: ArbioDataSource, unitId: string) =>
  data.unit(unitId)?.profile.name ?? unitId;

/** A human-readable reason naming the change (no guest names). */
export const occupancyChangeReason = (change: OccupancyChange, data: ArbioDataSource): Reason => {
  switch (change.kind) {
    case 'new_booking': {
      const r = change.reservation;
      return reason(
        'occupancy_new_booking',
        `New booking for ${unitName(data, r.unitId)} from ${formatLocalDate(r.arrivalDate)} to ${formatLocalDate(
          r.departureDate,
        )} (${plural(r.numberOfGuests, 'guest')}).`,
        [
          change.source,
          source('reservations.json', r.resourceId, 'new booking (not in the snapshot)'),
        ],
      );
    }
    case 'cancellation': {
      const r = data.reservation(change.reservationId);
      return reason(
        'occupancy_cancellation',
        `Booking for ${r ? unitName(data, r.unitResourceId) : 'a flat'}${
          r ? ` from ${formatLocalDate(r.arrivalDate)} to ${formatLocalDate(r.departureDate)}` : ''
        } was cancelled.`,
        [change.source, source('reservations.json', change.reservationId, 'cancelled')],
      );
    }
    case 'extension': {
      const r = data.reservation(change.reservationId);
      return reason(
        'occupancy_extension',
        `Stay in ${r ? unitName(data, r.unitResourceId) : 'a flat'} extended until ${formatLocalDate(
          change.newDepartureDate,
        )}.`,
        [change.source, source('reservations.json', change.reservationId, 'extended')],
      );
    }
    case 'relocation':
      return reason(
        'occupancy_relocation',
        `A guest moves to ${unitName(data, change.toUnitId)} from ${formatLocalDate(change.fromDate)}.`,
        [change.source, source('reservations.json', change.reservationId, 'relocated')],
      );
  }
};

/** Buildings with an open building incident: never offered as a move. */
export const buildingsWithOpenIncidents = (tickets: readonly Case[]): string[] =>
  [
    ...new Set(
      tickets.flatMap((t) =>
        t.ticketKind === 'incident' && !isTerminal(t.status) && t.refs.buildingId
          ? [t.refs.buildingId]
          : [],
      ),
    ),
  ].sort();

export interface ReassessInput {
  readonly change: OccupancyChange;
  readonly tickets: readonly Case[];
  /** Data that already includes the change (applyOccupancyChanges). */
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly now: Date;
  readonly config?: CoreConfig;
}

/**
 * Re-runs assessPriority for every open repair in the building or property the change touches
 * and returns ApplyPriorityAssessment commands (actor: system) for those whose priority
 * changes. The first reason names the change, so PriorityChanged says why.
 */
export const reassessOnOccupancyChange = (input: ReassessInput): readonly Command[] => {
  const { change, tickets, data, jobs, now } = input;
  const config = input.config ?? defaultConfig;
  const units = unitsTouchedBy(change, data);
  const buildings = new Set(units.map((u) => data.buildingIdOf(u)).filter((b) => b !== undefined));
  const properties = new Set(units.map((u) => data.propertyIdOf(u)).filter((p) => p !== undefined));
  const avoid = buildingsWithOpenIncidents(tickets);
  const changeReason = occupancyChangeReason(change, data);
  const commands: Command[] = [];
  for (const ticket of [...tickets].sort((a, b) => a.id.localeCompare(b.id))) {
    const { buildingId, propertyId } = ticket.refs;
    const near =
      (buildingId !== null && buildings.has(buildingId)) ||
      (propertyId !== null && properties.has(propertyId));
    if (!near || !isRepair(ticket, config)) continue;
    const assessment = assessPriority(ticket, data, now, { jobs, config, avoidBuildingIds: avoid });
    if (assessment.priority === ticket.priority) continue;
    commands.push({
      type: 'ApplyPriorityAssessment',
      caseId: ticket.id,
      actor: SYSTEM_ACTOR,
      assessment: { ...assessment, reasons: [changeReason, ...assessment.reasons] },
    });
  }
  return commands;
};
