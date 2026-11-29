import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { reservations, tenants } from '../db/evidence-schema.js';

/**
 * Guest portal state that has no other owner (migration 0011). Everything else the guest sees is
 * projected from the case core and the W1 evidence tables at read time.
 * - guest_requests: stay requests (late check-out, extension, ...) and their authoritative status.
 *   The same Idempotency-Key + body replays the stored request (ADR 0005).
 * - guest_notification_reads: which derived notifications a guest has read.
 * Both are keyed by (tenant, reservation): a guest only ever reads rows of their own reservation.
 */

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export interface GuestRequestDetails {
  readonly requestedDate: string | null;
  readonly requestedTime: string | null;
  readonly nights: number | null;
  readonly text: string | null;
}

export const GUEST_REQUEST_KINDS = [
  'late_checkout',
  'early_checkin',
  'extend_stay',
  'extra_cleaning',
  'item_request',
  'parking',
  'other',
] as const;
export const GUEST_REQUEST_STATUSES = [
  'submitted',
  'reviewing',
  'approved',
  'declined',
  'cancelled',
] as const;

/** `"<column>" in ('a', 'b')` for CHECK constraints (values inlined, escaped: DDL has no binds). */
const inList = (column: 'kind' | 'status', values: readonly string[]) =>
  sql`${sql.identifier(column)} in (${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )})`.inlineParams();

export const guestRequests = pgTable(
  'guest_requests',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    /** `req_` + 32 hex (GuestRequestId). */
    id: text('id').notNull(),
    reservationId: text('reservation_id').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    details: jsonb('details').$type<GuestRequestDetails>().notNull(),
    /** Money (contract MoneySchema) proposed by staff/policy; binding only once approved. */
    quote: jsonb('quote').$type<{ amountMinor: number; currency: string } | null>(),
    /** The case the central planner opened for the request (from the turn ACK), if any. */
    caseId: text('case_id'),
    conversationId: text('conversation_id'),
    turnId: text('turn_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    /** sha256 of the canonical request body (same key + different body → 422). */
    bodyHash: text('body_hash').notNull(),
    submittedAt: tz('submitted_at').notNull(),
    decidedAt: tz('decided_at'),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'guest_requests_pk', columns: [t.tenantId, t.id] }),
    foreignKey({
      name: 'guest_requests_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
    unique('guest_requests_idempotency_unique').on(t.tenantId, t.reservationId, t.idempotencyKey),
    index('guest_requests_reservation_idx').on(t.tenantId, t.reservationId, t.submittedAt),
    check('guest_requests_id_format', sql`${t.id} ~ '^req_[0-9a-z]{8,40}$'`),
    check('guest_requests_kind_check', inList('kind', GUEST_REQUEST_KINDS)),
    check('guest_requests_status_check', inList('status', GUEST_REQUEST_STATUSES)),
  ],
);

export const guestNotificationReads = pgTable(
  'guest_notification_reads',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    reservationId: text('reservation_id').notNull(),
    notificationId: text('notification_id').notNull(),
    readAt: tz('read_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'guest_notification_reads_pk',
      columns: [t.tenantId, t.reservationId, t.notificationId],
    }),
    foreignKey({
      name: 'guest_notification_reads_reservation_fk',
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [reservations.tenantId, reservations.id],
    }),
  ],
);
