import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ReservationChange } from '../domain/case.js';
import type { ProposedCase } from '../domain/commands.js';
import { assessArrivalReadiness, effectiveCheckOut, jobStartAt } from '../jobs/cleaning-rules.js';
import type { Job } from '../jobs/job.js';
import { addDays, fromLocal, iso, toLocal } from '../shared/time.js';

/**
 * Departure cleanings that clash with the (changed) stay:
 * - extension: the old departure cleaning is still in the plan (HOW_WE_WORK §3 "what often goes wrong");
 * - late check-out: the cleaner would arrive while the guest is still there (§1);
 * - same-day arrival: the flat cannot be ready by check-in time (§1, §2, §9 "never ask a guest to wait without telling them until when").
 */
export const detectCleaningConflicts = (input: {
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly changes: readonly ReservationChange[];
  readonly now: Date;
  readonly config: CoreConfig;
  readonly lookaheadDays?: number;
}): readonly ProposedCase[] => {
  const { data, jobs, changes, now, config } = input;
  const out: ProposedCase[] = [];
  for (const job of jobs) {
    if (job.type !== 'departure_cleaning' || job.status !== 'not_started' || !job.reservationId)
      continue;
    const reservation = data.reservation(job.reservationId);
    const resolved = data.resolveUnit(job.unitId);
    if (!reservation || !resolved || !job.scheduledDate) continue;
    const tz = resolved.timeZone;
    const today = toLocal(now, tz).date;
    if (job.scheduledDate < today || job.scheduledDate > addDays(today, input.lookaheadDays ?? 7))
      continue;
    const base = {
      scope: 'unit' as const,
      unitIds: [job.unitId],
      buildingId: resolved.building.resourceId,
      propertyId: resolved.property.resourceId,
      guestVisibility: 'after_notice' as const,
      isBuildingEmergency: false,
      warnings: [],
      category: 'cleaning' as const,
    };
    const partner = { kind: 'cleaning_partner' as const, name: resolved.region.cleaningPartner };
    const out_ = effectiveCheckOut(reservation, changes);
    const start = jobStartAt(job, tz);

    if (out_.date > job.scheduledDate) {
      out.push({
        ...base,
        detector: 'cleaning_conflict',
        dedupeKey: `cleaning_conflict:during_stay:${job.jobId}`,
        title: `${resolved.name}: departure cleaning ${job.scheduledDate} is still planned but the guest now stays until ${out_.date}`,
        priority: 'high',
        affectedReservations: [
          {
            reservationId: reservation.resourceId,
            unitId: job.unitId,
            relation: 'in_stay',
            language: reservation.guest.preferredLanguage,
          },
        ],
        owningTeam: 'guest_comm_de_at',
        subtickets: [
          {
            kind: 'move_cleaning',
            owningTeam: 'guest_comm_de_at',
            description: `Remove or move departure cleaning job ${job.jobId} so no cleaner turns up mid-stay (HOW_WE_WORK §3).`,
            jobId: job.jobId,
            externalParty: partner,
          },
        ],
        notes: [],
        waitingReason: null,
        expectedResolutionAt: null,
      });
      continue;
    }

    const checkOutAt = fromLocal(out_.date, out_.time, tz);
    if (start && start.getTime() < checkOutAt.getTime()) {
      out.push({
        ...base,
        detector: 'cleaning_conflict',
        dedupeKey: `cleaning_conflict:before_checkout:${job.jobId}:${out_.time}`,
        title: `${resolved.name}: cleaner planned ${job.scheduledTime} but the guest leaves at ${out_.time}`,
        priority: 'high',
        affectedReservations: [
          {
            reservationId: reservation.resourceId,
            unitId: job.unitId,
            relation: 'in_stay',
            language: reservation.guest.preferredLanguage,
          },
        ],
        owningTeam: 'guest_comm_de_at',
        subtickets: [
          {
            kind: 'move_cleaning',
            owningTeam: 'guest_comm_de_at',
            description: `Move cleaning job ${job.jobId} to ${out_.time} together with the check-out (HOW_WE_WORK §1).`,
            jobId: job.jobId,
            externalParty: partner,
          },
        ],
        notes: [],
        waitingReason: null,
        expectedResolutionAt: null,
      });
    }

    for (const arriving of data.arrivalsOn(job.unitId, job.scheduledDate)) {
      if (arriving.resourceId === reservation.resourceId) continue;
      const readiness = assessArrivalReadiness({ arriving, data, jobs, changes, config });
      if (!readiness.conflict || !readiness.readyAt) continue;
      const ready = toLocal(readiness.readyAt, tz).time;
      const checkIn = toLocal(readiness.checkInAt, tz).time;
      out.push({
        ...base,
        detector: 'cleaning_conflict',
        dedupeKey: `cleaning_conflict:not_ready:${job.jobId}:${job.scheduledTime}:${out_.time}`,
        title: `${resolved.name}: not ready for the ${checkIn} arrival, cleaning ends about ${ready}`,
        priority: 'high',
        affectedReservations: [
          {
            reservationId: arriving.resourceId,
            unitId: job.unitId,
            relation: 'arriving',
            language: arriving.guest.preferredLanguage,
          },
        ],
        owningTeam: 'guest_comm_de_at',
        subtickets: [
          {
            kind: 'resolve_cleaning_conflict',
            owningTeam: 'guest_comm_de_at',
            description: `Cleaning job ${job.jobId} starts ${toLocal(readiness.cleaningStartAt ?? readiness.checkInAt, tz).time} and takes ~${Math.round(
              readiness.duration.minutes,
            )} min (${readiness.duration.source}, n=${readiness.duration.sampleSize}): ready about ${ready}, check-in is ${checkIn}. Agree a time with ${partner.name} and tell the arriving guest until when (HOW_WE_WORK §9).`,
            jobId: job.jobId,
            externalParty: partner,
            dueAt: iso(readiness.checkInAt),
          },
        ],
        notes: [
          `Cleaning duration is the median of ${readiness.duration.sampleSize} past cleanings in this unit; the unit notes may say otherwise.`,
        ],
        waitingReason: 'cleaning',
        expectedResolutionAt: iso(readiness.readyAt),
      });
    }
  }
  return out;
};
