import { z } from 'zod';
import { IsoSchema, LocalDateSchema, ReservationIdSchema, UnitIdSchema } from './common.js';
import {
  CaseStatusSchema,
  PrioritySchema,
  SubticketStatusSchema,
  TeamIdSchema,
  TicketKindSchema,
} from './enums.js';
import { NextActorSchema } from './tree.js';

/** Building view model: buildings are first-class. FROZEN after step 0. No personal data. */

export const TicketSummarySchema = z.object({
  id: z.string(),
  ticketKind: TicketKindSchema,
  title: z.string(),
  priority: PrioritySchema,
  /** Why it has this priority (latest PriorityChanged reasons; [] when never re-assessed). */
  priorityReasons: z.array(z.string()).default([]),
  status: z.union([CaseStatusSchema, SubticketStatusSchema]),
  owningTeam: TeamIdSchema,
  assignee: z.string().nullable(),
  dueAt: IsoSchema.nullable(),
  nextActor: NextActorSchema,
  unitIds: z.array(UnitIdSchema),
});
export type TicketSummary = z.infer<typeof TicketSummarySchema>;

export const UnitDaySchema = z.object({
  date: LocalDateSchema,
  occupied: z.boolean(),
  reservationId: ReservationIdSchema.nullable(),
});

export const BuildingUnitViewSchema = z.object({
  unitId: UnitIdSchema,
  name: z.string(),
  occupiedNow: z.boolean(),
  currentReservationId: ReservationIdSchema.nullable(),
  nextArrival: z.object({ reservationId: ReservationIdSchema, checkInAt: IsoSchema }).nullable(),
  /** Today and the next 6 nights. */
  next7Days: z.array(UnitDaySchema),
  freeNow: z.boolean(),
  openTicketIds: z.array(z.string()),
});
export type BuildingUnitView = z.infer<typeof BuildingUnitViewSchema>;

export const BuildingViewSchema = z.object({
  buildingId: z.string(),
  name: z.string(),
  propertyId: z.string(),
  propertyName: z.string(),
  city: z.string(),
  units: z.array(BuildingUnitViewSchema),
  occupancy: z.object({
    totalUnits: z.number().int(),
    occupiedNow: z.number().int(),
    next7Days: z.array(
      z.object({ date: LocalDateSchema, occupied: z.number().int(), free: z.number().int() }),
    ),
  }),
  freeUnitIdsNow: z.array(UnitIdSchema),
  openTickets: z.object({
    urgent: z.array(TicketSummarySchema),
    high: z.array(TicketSummarySchema),
    medium: z.array(TicketSummarySchema),
    low: z.array(TicketSummarySchema),
  }),
  /** Who must act next, grouped: one entry per actor with the tickets waiting on them. */
  nextActors: z.array(z.object({ actor: NextActorSchema, ticketIds: z.array(z.string()) })),
  generatedAt: IsoSchema,
});
export type BuildingView = z.infer<typeof BuildingViewSchema>;
