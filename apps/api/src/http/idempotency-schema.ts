import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Idempotency-Key reservations and stored responses (ADR 0005). Migration:
 * drizzle/0007_idempotency_keys.sql (drizzle-kit reads this file; see drizzle.config.ts).
 * Scoped to tenant + principal + operation + key; kept ≥ 24 h (expires_at).
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    tenantId: text('tenant_id').notNull(),
    /** `<kind>:<id>` of the authenticated caller. */
    principal: text('principal').notNull(),
    operationId: text('operation_id').notNull(),
    key: text('key').notNull(),
    /** sha256 of method, path + query, If-Match and the canonical JSON body. */
    requestHash: text('request_hash').notNull(),
    state: text('state').$type<'in_progress' | 'completed'>().notNull(),
    status: integer('status'),
    headers: jsonb('headers').$type<Record<string, string>>(),
    body: jsonb('body').$type<unknown>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    primaryKey({
      name: 'idempotency_keys_pk',
      columns: [t.tenantId, t.principal, t.operationId, t.key],
    }),
    check('idempotency_keys_state_check', sql`${t.state} IN ('in_progress', 'completed')`),
    index('idempotency_keys_expires_idx').on(t.expiresAt),
  ],
);
