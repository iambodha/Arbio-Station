import type { ToolReceipt } from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const jobs = pgTable(
  'jobs',
  {
    tenantId: text('tenant_id').notNull(),
    id: text('id').notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status')
      .$type<'pending' | 'running' | 'completed' | 'failed' | 'cancelled'>()
      .notNull(),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: text('lease_until'),
    leaseToken: text('lease_token'),
    idempotencyKey: text('idempotency_key').notNull(),
    nextRunAt: text('next_run_at').notNull(),
    lastError: text('last_error'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index('jobs_intake_idx').on(t.tenantId, t.kind, sql`(${t.payload}->>'intakeId')`),
    index('jobs_case_idx').on(t.tenantId, t.kind, sql`(${t.payload}->>'caseId')`),
    index('jobs_finished_idx').on(t.status, sql`(${t.payload}->>'finishedAt')`),
    index('jobs_due_idx').on(t.status, t.nextRunAt),
    unique('jobs_tenant_id_idempotency_key_unique').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('jobs_intake_running_idx')
      .on(t.tenantId)
      .where(sql`${t.kind} = 'intake_correlate' AND ${t.status} = 'running'`),
    check(
      'jobs_status_check',
      sql`${t.status} IN ('pending','running','completed','failed','cancelled')`,
    ),
  ],
);

export const intakeSignatures = pgTable(
  'intake_signatures',
  {
    digest: text('digest').primaryKey(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => [index('intake_signatures_expiry_idx').on(t.expiresAt)],
);
export const intakeRateLimits = pgTable('intake_rate_limits', {
  keyId: text('key_id').primaryKey(),
  bucket: integer('bucket').notNull(),
  count: integer('count').notNull(),
});

/** Provider simulator state is durable, including its dedupe ledger. No access codes are stored. */
export const adapterEffects = pgTable(
  'adapter_effects',
  {
    tenantId: text('tenant_id').notNull(),
    key: text('key').notNull(),
    toolId: text('tool_id').notNull(),
    receipt: jsonb('receipt').$type<ToolReceipt>().notNull(),
    input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.key] }),
    index('adapter_provider_idx').on(
      t.tenantId,
      sql`(${t.receipt}->>'adapterId')`,
      sql`(${t.receipt}->>'providerRef')`,
    ),
    index('adapter_tool_idx').on(t.tenantId, t.toolId),
    index('adapter_reservation_idx').on(t.tenantId, sql`(${t.input}->>'reservationId')`),
    index('adapter_result_unit_idx').on(t.tenantId, sql`(${t.receipt}->'result'->>'unitId')`),
    index('adapter_lock_idx').on(t.tenantId, sql`(${t.input}->>'lockId')`),
  ],
);

export const intakeEvents = pgTable(
  'execution_intake',
  {
    tenantId: text('tenant_id').notNull(),
    clientId: text('client_id').notNull(),
    eventId: text('event_id').notNull(),
    id: text('id').notNull(),
    kind: text('kind').notNull(),
    receivedAt: text('received_at').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    digest: text('digest').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.clientId, t.eventId] }),
    index('execution_intake_id_idx').on(t.tenantId, t.id),
    index('execution_intake_received_idx').on(t.receivedAt),
  ],
);

/** Small dedupe tombstones survive intake retention; refreshed while a condition persists. */
export const detectorConditions = pgTable(
  'detector_conditions',
  {
    tenantId: text('tenant_id').notNull(),
    eventId: text('event_id').notNull(),
    receivedAt: text('received_at').notNull(),
    seenAt: text('seen_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.eventId] }),
    index('detector_conditions_seen_idx').on(t.seenAt),
  ],
);
