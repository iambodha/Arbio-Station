import { z } from 'zod';
import { JobPlanEventSchema } from '../jobs/job.js';
import {
  type Actor,
  actorIdOf,
  auditOf,
  HourMinuteSchema,
  IsoSchema,
  LocalDateSchema,
  ReservationIdSchema,
} from './common.js';
import { EventSourceSchema } from './enums.js';
import { IntentKindSchema } from './intent.js';
import { OccupancyChangeSchema } from './priority.js';
import { RequestCheckSchema, RequestDetailsSchema } from './request.js';

/**
 * The station stream: facts the API records that belong to no single ticket but must be in
 * the hash-chained audit trail: who issued a guest link, what a guest asked for (with the
 * guest's session), and every occupancy and cleaning-plan change that re-assesses priorities.
 * Resource ids, dates and enums only: no names, no codes, no guest text.
 */
export const STATION_STREAM_ID = 'station';

const envelope = {
  /** `station:${seq}` */
  eventId: z.string(),
  streamId: z.literal(STATION_STREAM_ID),
  seq: z.number().int().positive(),
  source: EventSourceSchema,
  actorId: z.string().nullable(),
  sessionId: z.string().nullable(),
  mfaVerified: z.boolean(),
  approvedBy: z.string().nullable(),
  occurredAt: IsoSchema,
  timerKey: z.string().nullable(),
};

const ev = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), payload });

export const StationEventSchema = z.discriminatedUnion('type', [
  /** A staff member issued a guest link (the token itself is never stored). */
  ev(
    'GuestLinkIssued',
    z.object({
      reservationId: ReservationIdSchema,
      linkId: z.string().max(100),
      expiresAt: IsoSchema,
    }),
  ),
  /** The verified guest sent an intent through the guest app. */
  ev(
    'GuestIntentReceived',
    z.object({
      intentId: z.string().max(300),
      reservationId: ReservationIdSchema,
      kind: IntentKindSchema,
      ticketId: z.string().max(200).nullable(),
      /** Request details (times, dates, nights, item only; never free text). Absent on old events. */
      details: RequestDetailsSchema.optional(),
      /** Station's instant answer to a request, from the planner's feasibility logic. */
      check: RequestCheckSchema.optional(),
    }),
  ),
  /** Who sleeps where changed; every repair nearby was re-assessed. */
  ev(
    'OccupancyChangeRecorded',
    z.object({ change: OccupancyChangeSchema, ref: z.string().max(300) }),
  ),
  /** Any change to the cleaning and repair plan (replayed into the job plan at boot). */
  ev('JobPlanChanged', z.object({ change: JobPlanEventSchema })),
  /** A staff member revoked a guest link: the token is refused from now on. */
  ev(
    'GuestLinkRevoked',
    z.object({ reservationId: ReservationIdSchema, linkId: z.string().max(100) }),
  ),
  /** Legacy (replayed only): a partner moved a job in the cleaning and repair plan. */
  ev(
    'CleaningPlanChanged',
    z.object({
      jobId: z.number().int().positive(),
      scheduledDate: LocalDateSchema,
      scheduledTime: HourMinuteSchema,
      reason: z.string().max(500),
    }),
  ),
]);
export type StationEvent = z.infer<typeof StationEventSchema>;
export type StationEventType = StationEvent['type'];

/** The next station event (pure: the caller supplies the sequence number and time). */
export const stationEvent = (
  type: StationEventType,
  payload: StationEvent['payload'],
  actor: Actor,
  seq: number,
  at: Date,
  approvedBy: string | null = null,
): StationEvent =>
  StationEventSchema.parse({
    eventId: `${STATION_STREAM_ID}:${seq}`,
    streamId: STATION_STREAM_ID,
    seq,
    type,
    payload,
    source: actor.source,
    actorId: actorIdOf(actor),
    ...auditOf(actor),
    approvedBy,
    occurredAt: at.toISOString(),
    timerKey: null,
  });
