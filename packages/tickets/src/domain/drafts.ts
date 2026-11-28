import { z } from 'zod';
import { AffectedReservationSchema, ExternalPartySchema, IsoSchema } from './common.js';
import {
  CategorySchema,
  PrioritySchema,
  ScopeSchema,
  TeamIdSchema,
  WaitingReasonSchema,
  WorkKindSchema,
} from './enums.js';

/**
 * Input shapes used by commands, detectors and agent proposals. Kept apart from commands.ts
 * so agent.ts can use them without an import cycle. FROZEN after step 0.
 */

/** A subticket as requested; the core fills in id, status, timestamps and a default due time. */
export const SubticketDraftSchema = z.object({
  kind: WorkKindSchema,
  owningTeam: TeamIdSchema,
  /** Optional person in owningTeam. */
  assignee: z.string().min(1).optional(),
  description: z.string().min(1).max(1000),
  priority: PrioritySchema.optional(),
  dueAt: IsoSchema.optional(),
  jobId: z.number().int().optional(),
  externalParty: ExternalPartySchema.optional(),
  blockedBy: z
    .object({
      kind: z.enum(['subticket', 'action', 'owner_consent', 'external_party']),
      ref: z.string(),
    })
    .optional(),
  needsLead: z.boolean().optional(),
});
export type SubticketDraft = z.infer<typeof SubticketDraftSchema>;

export const WarningDraftSchema = z.object({
  code: z.string(),
  message: z.string(),
  dueAt: IsoSchema.nullable(),
  ref: z.string().nullable(),
});
export type WarningDraft = z.infer<typeof WarningDraftSchema>;

/** What a detector, the incident logic or the planner proposes to open. Pure data. */
export const ProposedCaseSchema = z.object({
  detector: z.string(),
  /** Running a detector twice must not open the same case twice. */
  dedupeKey: z.string(),
  title: z.string(),
  category: CategorySchema,
  priority: PrioritySchema,
  scope: ScopeSchema,
  unitIds: z.array(z.string()),
  buildingId: z.string().nullable(),
  propertyId: z.string().nullable(),
  affectedReservations: z.array(AffectedReservationSchema),
  owningTeam: TeamIdSchema,
  guestVisibility: z.enum(['always', 'after_notice']),
  isBuildingEmergency: z.boolean(),
  subtickets: z.array(SubticketDraftSchema),
  warnings: z.array(WarningDraftSchema),
  notes: z.array(z.string()),
  waitingReason: WaitingReasonSchema.nullable(),
  expectedResolutionAt: IsoSchema.nullable(),
});
export type ProposedCase = z.infer<typeof ProposedCaseSchema>;
