import { z } from 'zod';
import { ExternalOutcomeSchema } from './case.js';
import {
  ExternalPartySchema,
  HourMinuteSchema,
  IsoSchema,
  LocalDateSchema,
  ReservationIdSchema,
  UnitIdSchema,
} from './common.js';
import { NewReservationSchema } from './priority.js';

/**
 * Inputs from the outside. FROZEN after step 0. UNTRUSTED: strict objects, so a bot cannot
 * smuggle in actions, tiers, approvers or amounts. The core maps intents to actions.
 */

export const IntentKindSchema = z.enum([
  'guest_reports_problem',
  'guest_requests_hotel',
  'guest_requests_relocation',
  'guest_requests_compensation',
  'guest_requests_late_checkout',
  'guest_requests_early_checkin',
  'guest_requests_extension',
  'guest_reports_fixed',
  'guest_reports_still_broken',
  'guest_confirms_move',
  'guest_declines_move',
  'guest_needs_backup_access',
  'guest_asks_question',
]);
export type IntentKind = z.infer<typeof IntentKindSchema>;

/** What the voice/chat bot understood. Bots send intents, never actions. */
export const IntentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Idempotency key. */
  intentId: z.string().min(1).max(200),
  kind: IntentKindSchema,
  channel: z.enum(['voice', 'chat']),
  botId: z.string().min(1).max(100),
  reservationId: ReservationIdSchema,
  conversationId: z.string().max(200).optional(),
  /** The ticket the bot was talking about, if any. */
  ticketId: z.string().max(200).optional(),
  occurredAt: IsoSchema,
  details: z
    .strictObject({
      requestedTime: HourMinuteSchema.optional(),
      requestedDate: LocalDateSchema.optional(),
      nights: z.number().int().positive().max(30).optional(),
      text: z.string().max(1000).optional(),
    })
    .default({}),
  confidence: z.number().min(0).max(1),
});
export type Intent = z.infer<typeof IntentSchema>;
export type IntentDraft = z.input<typeof IntentSchema>;

/** Technician notes, emails, device events, partner updates, new bookings (POST /intake/external-event). */
export const ExternalEventInputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Idempotency key. */
  eventId: z.string().min(1).max(200),
  kind: z.enum([
    'technician_note',
    'email',
    'device_event',
    'partner_update',
    'phone_call',
    'new_booking',
    'cancellation',
    'outside_world',
  ]),
  occurredAt: IsoSchema,
  party: ExternalPartySchema.optional(),
  ticketId: z.string().max(200).optional(),
  reservationId: ReservationIdSchema.optional(),
  unitId: UnitIdSchema.optional(),
  smartLockId: z
    .string()
    .regex(/^sml-[0-9a-f]{12}$/)
    .optional(),
  jobId: z.number().int().optional(),
  text: z.string().max(4000),
  outcome: ExternalOutcomeSchema.optional(),
  batteryLevel: z.number().min(0).max(100).optional(),
  /** For kind new_booking. */
  reservation: NewReservationSchema.optional(),
});
export type ExternalEventInput = z.infer<typeof ExternalEventInputSchema>;
