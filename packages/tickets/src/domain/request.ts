import { z } from 'zod';
import { HourMinuteSchema, LocalDateSchema } from './common.js';
import { IntentKindSchema, RequestItemSchema } from './intent.js';

/**
 * Station's instant, honest answer to a guest request (late check-out, item, parking, …),
 * computed with the same feasibility logic the planner uses (agent/intents.ts). It holds only
 * guest-safe values (times, dates, a flat name, an item): the guest app renders it through
 * templates (guest-view/requests.ts), never as free text.
 */

export const RequestOutcomeSchema = z.enum([
  /** Looks possible: a person confirms shortly. */
  'possible',
  /** Not as asked, but a nearby option works (the alternative). */
  'partly',
  /** Not possible, with the reason. */
  'not_possible',
  /** Station cannot tell from the data: a person checks (parking, items without inventory). */
  'checking',
]);
export type RequestOutcome = z.infer<typeof RequestOutcomeSchema>;

export const RequestCheckCodeSchema = z.enum([
  'late_checkout_possible',
  'late_checkout_until',
  'late_checkout_not_possible',
  'early_checkin_possible',
  'early_checkin_from',
  'early_checkin_not_possible',
  'extension_possible',
  'extension_other_flat',
  'extension_not_possible',
  'item_in_flat',
  'item_bring',
  'item_checking',
  'parking_checking',
  'parking_none_on_site',
  'cleaning_possible',
  'cleaning_already_planned',
  'cleaning_outside_stay',
]);
export type RequestCheckCode = z.infer<typeof RequestCheckCodeSchema>;

/** Details of a request the guest can send as is (the alternative button). */
export const RequestDetailsSchema = z.object({
  requestedTime: HourMinuteSchema.optional(),
  requestedDate: LocalDateSchema.optional(),
  nights: z.number().int().positive().max(60).optional(),
  untilDate: LocalDateSchema.optional(),
  item: RequestItemSchema.optional(),
});
export type RequestDetails = z.infer<typeof RequestDetailsSchema>;

export const RequestCheckSchema = z.object({
  outcome: RequestOutcomeSchema,
  code: RequestCheckCodeSchema,
  /** Guest-safe values for the template. */
  values: z.object({
    time: HourMinuteSchema.optional(),
    date: LocalDateSchema.optional(),
    /** When the next guest arrives (time only, never who). */
    arrivalTime: HourMinuteSchema.optional(),
    /** Another Arbio flat by its public name. */
    unit: z.string().max(100).optional(),
    item: RequestItemSchema.optional(),
  }),
  /** Another request that would work, offered as a button. */
  alternative: z
    .object({ kind: IntentKindSchema, details: RequestDetailsSchema })
    .nullable(),
  /** Arbio may charge for it: the guest is told before anything is confirmed. No amounts. */
  feeMayApply: z.boolean(),
});
export type RequestCheck = z.infer<typeof RequestCheckSchema>;
