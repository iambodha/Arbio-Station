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

export const intakeSignatures = pgTable('intake_signatures', {
  digest: text('digest').primaryKey(),
  expiresAt: text('expires_at').notNull(),
});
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
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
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
  (t) => [primaryKey({ columns: [t.tenantId, t.clientId, t.eventId] })],
);
