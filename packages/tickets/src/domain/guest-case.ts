import { z } from 'zod';
import {
  HourMinuteSchema,
  IsoSchema,
  LocalDateSchema,
  ReservationIdSchema,
  UnitIdSchema,
} from './common.js';
import { CategorySchema, PrioritySchema } from './enums.js';

/**
 * GuestCaseInput: what the extraction step (owned by the guest-app team) hands to the core.
 * It is UNTRUSTED input: objects are strict, so it cannot smuggle in tiers, approvals,
 * amounts to pay or team assignments. The core decides those. See CONTRACT.md.
 */
export const GuestRequestSchema = z.strictObject({
  kind: z.enum([
    'repair',
    'relocation',
    'hotel',
    'compensation',
    'refund',
    'late_checkout',
    'early_checkin',
    'extension',
    'item',
    'information',
    'other',
  ]),
  detail: z.string().max(500).optional(),
  requestedTime: HourMinuteSchema.optional(),
  requestedDate: LocalDateSchema.optional(),
});
export type GuestRequest = z.infer<typeof GuestRequestSchema>;

export const ImpactSchema = z.strictObject({
  nightsAffected: z.number().min(0).max(60),
  severity: z.enum(['minor', 'major', 'severe']),
});
export type Impact = z.infer<typeof ImpactSchema>;

export const DemandedCompensationSchema = z.strictObject({
  percentOfStay: z.number().min(0).max(100).optional(),
  amountEur: z.number().nonnegative().optional(),
});

export const GuestCaseInputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Idempotency key: the same extraction applied twice changes nothing. */
  extractionId: z.string().min(1).max(200),
  conversationId: z.string().min(1).max(200),
  reservationId: ReservationIdSchema,
  /** Optional; when given it must match the reservation's unit. */
  unitId: UnitIdSchema.optional(),
  /** When the guest first reported it. SLA clocks start here. */
  reportedAt: IsoSchema,
  language: z.string().min(2).max(8),
  category: CategorySchema,
  title: z.string().min(1).max(140),
  summary: z.string().max(4000),
  /** A suggestion only. The core applies safety floors and never lowers an existing priority. */
  suggestedPriority: PrioritySchema,
  symptoms: z.array(z.string().max(500)).max(20).default([]),
  selfHelpTried: z.array(z.string().max(500)).max(20).default([]),
  guestRequests: z.array(GuestRequestSchema).max(10).default([]),
  /** Small children, illness, disability, pregnancy. */
  vulnerableGuests: z.boolean().default(false),
  /** Recorded for context. It never changes priority or compensation. */
  reviewThreat: z.boolean().default(false),
  demandedCompensation: DemandedCompensationSchema.nullable().default(null),
  impact: ImpactSchema.nullable().default(null),
  confidence: z.number().min(0).max(1),
  /**
   * The guest said yes to "Shall I send this to the Arbio team?" (docs/product/CONTRACTS.md §4).
   * Voice/chat intake without it is refused by the API.
   */
  guestConfirmed: z.boolean().default(false),
});
export type GuestCaseInput = z.infer<typeof GuestCaseInputSchema>;
/** What callers may send (defaults not yet applied). */
export type GuestCaseInputDraft = z.input<typeof GuestCaseInputSchema>;
