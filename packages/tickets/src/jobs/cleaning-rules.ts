import type { CoreConfig } from '../config/index.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import type { ReservationChange } from '../domain/case.js';
import {
  addMinutes,
  ceilTo,
  floorTo,
  fromLocal,
  maxDate,
  minutesBetween,
  type TimeZone,
  toLocal,
} from '../shared/time.js';
import type { Job } from './job.js';

export interface CleaningDuration {
  readonly minutes: number;
  readonly source: 'median_of_past_jobs' | 'fallback';
  readonly sampleSize: number;
}

export const jobStartAt = (job: Job, tz: TimeZone): Date | null =>
  job.scheduledDate && job.scheduledTime
    ? fromLocal(job.scheduledDate, job.scheduledTime, tz)
    : null;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
};

/**
 * How long a departure cleaning takes in this unit: the median of past finished departure
 * cleanings (scheduled start → finishedAt). Fallback when there is no history: 3 h.
 */
export const estimateCleaningDuration = (
  unitId: string,
  jobs: readonly Job[],
  tz: TimeZone,
  config: CoreConfig,
): CleaningDuration => {
  const samples = jobs
    .filter(
      (j) => j.unitId === unitId && j.type === 'departure_cleaning' && j.status === 'finished',
    )
    .map((j) => {
      const start = jobStartAt(j, tz);
      return start && j.finishedAt ? minutesBetween(start, new Date(j.finishedAt)) : null;
    })
    .filter((m): m is number => m !== null && m > 0 && m < 12 * 60);
  if (samples.length === 0) {
    return { minutes: config.cleaning.fallbackDurationMinutes, source: 'fallback', sampleSize: 0 };
  }
  return { minutes: median(samples), source: 'median_of_past_jobs', sampleSize: samples.length };
};

export const departureCleaningFor = (
  reservationId: string,
  jobs: readonly Job[],
): Job | undefined =>
  jobs.find(
    (j) =>
      j.reservationId === reservationId &&
      j.type === 'departure_cleaning' &&
      j.status !== 'cancelled',
  );

/** Effective check-out of a reservation, after approved late check-outs and extensions. */
export const effectiveCheckOut = (
  reservation: ReservationRecord,
  changes: readonly ReservationChange[],
): { readonly date: string; readonly time: string } => {
  let date = reservation.departureDate;
  let time = reservation.checkOutTime;
  for (const c of changes) {
    if (c.reservationId !== reservation.resourceId) continue;
    if (c.kind === 'late_checkout') time = c.newCheckOutTime;
    if (c.kind === 'extension') date = c.newDepartureDate;
  }
  return { date, time };
};

export interface ArrivalReadiness {
  readonly arrivingReservationId: string;
  readonly checkInAt: Date;
  readonly departingReservationId: string | null;
  readonly cleaningJobId: number | null;
  readonly cleaningStartAt: Date | null;
  readonly duration: CleaningDuration;
  /** Honest ready time, rounded up to the next quarter hour. */
  readonly readyAt: Date | null;
  readonly conflict: boolean;
}

/** When will the flat be ready for a guest arriving on the same day as a departure? */
export const assessArrivalReadiness = (input: {
  readonly arriving: ReservationRecord;
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly changes: readonly ReservationChange[];
  readonly config: CoreConfig;
}): ArrivalReadiness => {
  const { arriving, data, jobs, changes, config } = input;
  const unitId = arriving.unitResourceId;
  const tz = data.resolveUnit(unitId)?.timeZone ?? 'Europe/Berlin';
  const checkInAt = data.reservationTimes(arriving).checkInAt;
  const duration = estimateCleaningDuration(unitId, jobs, tz, config);
  const departing = data
    .reservationsForUnit(unitId)
    .find(
      (r) =>
        r.resourceId !== arriving.resourceId &&
        r.lifecycleState !== 'cancelled' &&
        effectiveCheckOut(r, changes).date === arriving.arrivalDate,
    );
  const job = departing ? departureCleaningFor(departing.resourceId, jobs) : undefined;
  if (!departing || !job) {
    return {
      arrivingReservationId: arriving.resourceId,
      checkInAt,
      departingReservationId: departing?.resourceId ?? null,
      cleaningJobId: job?.jobId ?? null,
      cleaningStartAt: null,
      duration,
      readyAt: null,
      conflict: false,
    };
  }
  const out = effectiveCheckOut(departing, changes);
  const checkOutAt = fromLocal(out.date, out.time, tz);
  const scheduled = jobStartAt(job, tz) ?? checkOutAt;
  const cleaningStartAt = maxDate(scheduled, checkOutAt);
  const readyAt =
    job.status === 'finished' && job.finishedAt
      ? new Date(job.finishedAt)
      : ceilTo(addMinutes(cleaningStartAt, duration.minutes), config.cleaning.roundToMinutes);
  return {
    arrivingReservationId: arriving.resourceId,
    checkInAt,
    departingReservationId: departing.resourceId,
    cleaningJobId: job.jobId,
    cleaningStartAt,
    duration,
    readyAt,
    conflict: readyAt.getTime() > checkInAt.getTime(),
  };
};

export interface LateCheckoutAssessment {
  readonly reservationId: string;
  readonly requestedCheckOutAt: Date;
  readonly cleaningJobId: number | null;
  readonly cleanerStartAt: Date | null;
  readonly duration: CleaningDuration;
  readonly nextArrival: { readonly reservationId: string; readonly checkInAt: Date } | null;
  /** Ready time for the next guest if the late check-out is approved. */
  readonly readyAtIfApproved: Date | null;
  /** True when the cleaning still finishes before the next check-in, or nothing moves. */
  readonly fits: boolean;
  /** Latest check-out that adds no delay for the next guest (HH:MM), or null if no next guest. */
  readonly latestFittingCheckOutTime: string | null;
  readonly explanation: string;
}

/**
 * HOW_WE_WORK §1: the cleaning moves with the check-out. A late check-out only "fits" when the
 * moved cleaning still finishes before a same-day arrival, or when the guest leaves before the
 * cleaner would start anyway. Otherwise it needs a person (human_only), and we suggest the
 * latest check-out that adds no delay.
 */
export const assessLateCheckout = (input: {
  readonly reservation: ReservationRecord;
  readonly requestedCheckOutTime: string;
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly changes: readonly ReservationChange[];
  readonly config: CoreConfig;
}): LateCheckoutAssessment => {
  const { reservation, requestedCheckOutTime, data, jobs, changes, config } = input;
  const unitId = reservation.unitResourceId;
  const tz = data.resolveUnit(unitId)?.timeZone ?? 'Europe/Berlin';
  const out = effectiveCheckOut(reservation, changes);
  const requestedCheckOutAt = fromLocal(out.date, requestedCheckOutTime, tz);
  const duration = estimateCleaningDuration(unitId, jobs, tz, config);
  const job = departureCleaningFor(reservation.resourceId, jobs);
  const cleanerStartAt = job ? jobStartAt(job, tz) : null;
  const next = data
    .arrivalsOn(unitId, out.date)
    .find((r) => r.resourceId !== reservation.resourceId);
  const nextArrival = next
    ? { reservationId: next.resourceId, checkInAt: data.reservationTimes(next).checkInAt }
    : null;

  if (!nextArrival) {
    return {
      reservationId: reservation.resourceId,
      requestedCheckOutAt,
      cleaningJobId: job?.jobId ?? null,
      cleanerStartAt,
      duration,
      nextArrival: null,
      readyAtIfApproved: null,
      fits: true,
      latestFittingCheckOutTime: null,
      explanation: 'No guest arrives that day; the cleaning moves with the check-out.',
    };
  }

  const start = cleanerStartAt ?? requestedCheckOutAt;
  const movedStart = maxDate(start, requestedCheckOutAt);
  const readyAtIfApproved = ceilTo(
    addMinutes(movedStart, duration.minutes),
    config.cleaning.roundToMinutes,
  );
  const addsNoDelay = requestedCheckOutAt.getTime() <= start.getTime();
  const fits = addsNoDelay || readyAtIfApproved.getTime() <= nextArrival.checkInAt.getTime();
  const latestByDuration = addMinutes(nextArrival.checkInAt, -duration.minutes);
  const latest = floorTo(maxDate(start, latestByDuration), config.cleaning.roundToMinutes);
  const latestFittingCheckOutTime = toLocal(latest, tz).time;
  const hm = (d: Date) => toLocal(d, tz).time;
  const explanation = fits
    ? `Fits: cleaning starts ${hm(movedStart)} and takes ~${Math.round(duration.minutes)} min.`
    : `Does not fit: cleaning would start ${hm(movedStart)}, take ~${Math.round(
        duration.minutes,
      )} min (${duration.source}, n=${duration.sampleSize}) and finish ${hm(
        readyAtIfApproved,
      )}, after the next check-in at ${hm(nextArrival.checkInAt)}. Latest check-out that adds no delay: ${latestFittingCheckOutTime}.`;
  return {
    reservationId: reservation.resourceId,
    requestedCheckOutAt,
    cleaningJobId: job?.jobId ?? null,
    cleanerStartAt,
    duration,
    nextArrival,
    readyAtIfApproved,
    fits,
    latestFittingCheckOutTime,
    explanation,
  };
};

export type CleaningPlanStep =
  | {
      readonly op: 'reschedule';
      readonly jobId: number;
      readonly scheduledDate: string;
      readonly scheduledTime: string;
      readonly reason: string;
    }
  | { readonly op: 'cancel'; readonly jobId: number; readonly reason: string }
  | {
      readonly op: 'create_departure_cleaning';
      readonly unitId: string;
      readonly reservationId: string;
      readonly scheduledDate: string;
      readonly scheduledTime: string;
      readonly reason: string;
    };

/**
 * The two known failures from HOW_WE_WORK, encoded as rules:
 * - §1 a late check-out moves the cleaning time together with the check-out;
 * - §3 an extension removes (or moves) the old departure cleaning.
 */
export const planCleaningForReservationChange = (
  change: ReservationChange,
  data: ArbioDataSource,
  jobs: readonly Job[],
): readonly CleaningPlanStep[] => {
  const reservation = data.reservation(change.reservationId);
  if (!reservation) return [];
  const job = departureCleaningFor(reservation.resourceId, jobs);
  if (job?.status !== 'not_started') return [];
  switch (change.kind) {
    case 'late_checkout': {
      const current = job.scheduledTime ?? reservation.checkOutTime;
      if (current >= change.newCheckOutTime && job.scheduledDate === reservation.departureDate) {
        return [];
      }
      return [
        {
          op: 'reschedule',
          jobId: job.jobId,
          scheduledDate: job.scheduledDate ?? reservation.departureDate,
          scheduledTime: change.newCheckOutTime,
          reason: `Late check-out until ${change.newCheckOutTime}: the cleaning moves with the check-out (HOW_WE_WORK §1).`,
        },
      ];
    }
    case 'extension': {
      if (change.newReservationId) {
        return [
          {
            op: 'cancel',
            jobId: job.jobId,
            reason: `Stay extended by a new booking (${change.newReservationId}): the old departure cleaning is removed (HOW_WE_WORK §3.3).`,
          },
        ];
      }
      return [
        {
          op: 'reschedule',
          jobId: job.jobId,
          scheduledDate: change.newDepartureDate,
          scheduledTime: job.scheduledTime ?? reservation.checkOutTime,
          reason: `Stay extended until ${change.newDepartureDate}: the departure cleaning moves to the new departure day (HOW_WE_WORK §3).`,
        },
      ];
    }
    case 'early_checkin':
      return [];
  }
};
