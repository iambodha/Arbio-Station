import { z } from 'zod';
import {
  HourMinuteSchema,
  IsoSchema,
  LocalDateSchema,
  ReservationIdSchema,
  UnitIdSchema,
} from './common.js';
import { PrioritySchema } from './enums.js';

/** FROZEN after step 0. Building-aware priority and occupancy changes. */

/** Where a fact comes from: a data-pack file and id, HOW_WE_WORK section, config key or event. */
export const SourceRefSchema = z.object({
  file: z.enum([
    'units.json',
    'properties.json',
    'reservations.json',
    'conversations.json',
    'knowledge.json',
    'people.json',
    'cleaning_and_repairs.json',
    'smart_locks.json',
    'emails.json',
    'situations.json',
    'HOW_WE_WORK.md',
    'config',
    'event',
  ]),
  /** Resource id, job id, section (e.g. "§10.3"), config key or event id. */
  id: z.string(),
  note: z.string().nullable(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

/** A human-readable reason with the sources it rests on. */
export const ReasonSchema = z.object({
  /** Stable machine code, e.g. "free_unit_same_building", "guest_in_flat", "arrival_within_24h". */
  code: z.string(),
  text: z.string(),
  sources: z.array(SourceRefSchema),
});
export type Reason = z.infer<typeof ReasonSchema>;

export const RelocationCandidateSchema = z.object({
  unitId: UnitIdSchema,
  name: z.string(),
  tier: z.enum([
    'same_building_same_type',
    'same_building_equal_or_better',
    'same_property',
    'same_city',
  ]),
  from: IsoSchema,
  to: IsoSchema,
  /** HOW_WE_WORK §10.5: any downgrade must be said clearly. */
  downgrade: z.boolean(),
  downgradeNote: z.string().nullable(),
});
export type RelocationCandidate = z.infer<typeof RelocationCandidateSchema>;

/** Output of assessPriority(ticket, data, now). */
export const PriorityAssessmentSchema = z.object({
  ticketId: z.string(),
  priority: PrioritySchema,
  previousPriority: PrioritySchema.nullable(),
  reasons: z.array(ReasonSchema).min(1),
  /** A suitable free unit (same building, then same property); null when none. */
  relocation: RelocationCandidateSchema.nullable(),
  assessedAt: IsoSchema,
});
export type PriorityAssessment = z.infer<typeof PriorityAssessmentSchema>;

/** A reservation that did not exist in the snapshot (e.g. S07 "new Airbnb booking"). */
export const NewReservationSchema = z.strictObject({
  resourceId: ReservationIdSchema,
  unitId: UnitIdSchema,
  arrivalDate: LocalDateSchema,
  departureDate: LocalDateSchema,
  checkInTime: HourMinuteSchema,
  checkOutTime: HourMinuteSchema,
  numberOfGuests: z.number().int().positive().max(30),
  channelName: z.string().min(1).max(100),
  paymentState: z.string().min(1).max(50),
  preferredLanguage: z.string().min(2).max(10),
});
export type NewReservation = z.infer<typeof NewReservationSchema>;

const occupancyBase = { at: IsoSchema, source: SourceRefSchema };

/** Any change in who sleeps where. Every one of these re-runs assessPriority. */
export const OccupancyChangeSchema = z.discriminatedUnion('kind', [
  z.object({ ...occupancyBase, kind: z.literal('new_booking'), reservation: NewReservationSchema }),
  z.object({
    ...occupancyBase,
    kind: z.literal('cancellation'),
    reservationId: ReservationIdSchema,
  }),
  z.object({
    ...occupancyBase,
    kind: z.literal('extension'),
    reservationId: ReservationIdSchema,
    newDepartureDate: LocalDateSchema,
  }),
  z.object({
    ...occupancyBase,
    kind: z.literal('relocation'),
    reservationId: ReservationIdSchema,
    toUnitId: UnitIdSchema,
    fromDate: LocalDateSchema,
  }),
]);
export type OccupancyChange = z.infer<typeof OccupancyChangeSchema>;
