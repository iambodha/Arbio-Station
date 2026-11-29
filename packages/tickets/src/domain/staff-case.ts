import { z } from 'zod';
import { ReservationIdSchema, UnitIdSchema } from './common.js';
import { CategorySchema, PrioritySchema, TeamIdSchema } from './enums.js';

/**
 * A ticket a staff member opens by hand (POST /tickets). Strict: the caller cannot set tiers,
 * approvals or guest visibility; the core applies the priority floors and the SLA.
 */
export const StaffCaseInputSchema = z
  .strictObject({
    /** Idempotency key: the same request opens one ticket. */
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    title: z.string().trim().min(1).max(140),
    description: z.string().trim().min(1).max(4000),
    category: CategorySchema,
    priority: PrioritySchema.optional(),
    reservationId: ReservationIdSchema.optional(),
    unitId: UnitIdSchema.optional(),
    buildingId: z
      .string()
      .regex(/^bld-[0-9a-f]{12}$/)
      .optional(),
    owningTeam: TeamIdSchema.optional(),
  })
  .refine((t) => (t.reservationId ?? t.unitId ?? t.buildingId) !== undefined, {
    error: 'at least one of reservationId, unitId or buildingId is required',
  });
export type StaffCaseInput = z.infer<typeof StaffCaseInputSchema>;

/**
 * One outbound notification attempt (email to the guest, alert to staff). The recipient is a
 * hash, never the address; `reason` is a fixed code, never provider text.
 */
export const NotificationAttemptSchema = z.strictObject({
  notificationId: z.string().min(1).max(200),
  kind: z.enum(['guest_status_changed', 'guest_message', 'staff_urgent_ticket', 'staff_handover']),
  audience: z.enum(['guest', 'staff']),
  /** sha256 of the lower-cased address (first 16 hex), or null when there was no address. */
  to: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .nullable(),
  channel: z.string().min(1).max(40),
  delivered: z.boolean(),
  reason: z.enum(['not_configured', 'rejected', 'error', 'no_address']).nullable(),
  reservationId: ReservationIdSchema.nullable(),
});
export type NotificationAttempt = z.infer<typeof NotificationAttemptSchema>;
