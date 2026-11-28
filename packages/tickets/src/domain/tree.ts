import { z } from 'zod';
import { ActorRefSchema, IsoSchema } from './common.js';
import {
  CaseStatusSchema,
  PrioritySchema,
  SubticketStatusSchema,
  TeamIdSchema,
  WaitingReasonSchema,
} from './enums.js';

/**
 * Ticket tree and ownership shapes. FROZEN after step 0 (see docs/specs/LANES.md).
 *
 * Tree: incident (building scope, optional, own stream) → case (one guest problem, own stream,
 * guest-owned by Guest Communication) → subticket (work for exactly one team, lives inside its
 * parent's stream). Child cases of an incident are separate streams and roll up through
 * ChildTicketUpdated / ParentTicketUpdated events written by the service.
 */

/**
 * Who must act next on a ticket: always exactly one person, team, guest or external party,
 * plus the reason in plain words.
 */
export const NextActorSchema = z.object({
  kind: z.enum(['person', 'team', 'guest', 'external_party']),
  /** staffId (person) | TeamId (team) | reservationId (guest) | party name (external_party) */
  id: z.string(),
  /** The person's team, or the internal team that chases the guest / external party. */
  team: TeamIdSchema.nullable(),
  reason: z.string(),
  dueAt: IsoSchema.nullable(),
  /** Ticket in the tree where the move is needed: this ticket or one of its children. */
  ticketId: z.string(),
});
export type NextActor = z.infer<typeof NextActorSchema>;

/** A handover stays pending until the receiving team (or person) accepts it. */
export const PendingHandoverSchema = z.object({
  id: z.string(),
  fromTeam: TeamIdSchema,
  fromAssignee: z.string().nullable(),
  toTeam: TeamIdSchema,
  /** Optional: a specific person in toTeam. */
  toAssignee: z.string().nullable(),
  reason: z.string(),
  requestedAt: IsoSchema,
  requestedBy: ActorRefSchema,
  /** Set when tick escalated the unaccepted handover. */
  escalatedAt: IsoSchema.nullable(),
  /** Whom the unaccepted handover was escalated to (set together with escalatedAt). */
  escalatedTo: NextActorSchema.nullable(),
});
export type PendingHandover = z.infer<typeof PendingHandoverSchema>;

/** Summary of a child (subticket in the same stream, or a child case in its own stream). */
export const ChildRefSchema = z.object({
  id: z.string(),
  ticketKind: z.enum(['case', 'subticket']),
  title: z.string(),
  status: z.union([CaseStatusSchema, SubticketStatusSchema]),
  /** Not done, cancelled, closed or merged. */
  open: z.boolean(),
  priority: PrioritySchema,
  owningTeam: TeamIdSchema,
  assignee: z.string().nullable(),
  dueAt: IsoSchema.nullable(),
  nextActor: NextActorSchema.nullable(),
});
export type ChildRef = z.infer<typeof ChildRefSchema>;

/** What a child case knows about its parent incident (synced by the service). */
export const ParentSummarySchema = z.object({
  id: z.string(),
  status: CaseStatusSchema,
  waitingReason: WaitingReasonSchema.nullable(),
  expectedResolutionAt: IsoSchema.nullable(),
  expectedResolutionPrecision: z.enum(['time', 'day']),
  fixConfirmedAt: IsoSchema.nullable(),
  nextActor: NextActorSchema.nullable(),
});
export type ParentSummary = z.infer<typeof ParentSummarySchema>;
