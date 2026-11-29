import type { Problem } from '@arbio-station/contracts';
import type { OperationsEvent, OperationsSnapshot } from '@arbio-station/tickets';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import { tenants } from '../db/evidence-schema.js';

/**
 * Migration: drizzle/0004_cases.sql (drizzle-kit reads this file; see drizzle.config.ts), plus
 * 0010_case_tenant_fks.sql: case snapshots and the work outbox belong to a W1 tenant (`ten_` id
 * from the pack organisationId); history and problems reach it through their case. Scope refs
 * (reservation/unit/property ids) stay unenforced: they live in jsonb arrays, and live intake
 * must not wait for the next PMS/pack sync.
 */
export const caseSnapshots = pgTable(
  'case_snapshots',
  {
    tenantId: text('tenant_id').notNull(),
    caseId: text('case_id').notNull(),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<OperationsSnapshot>().notNull(),
    state: text('state').notNull(),
    team: text('team').notNull(),
    assignee: text('assignee'),
    propertyId: text('property_id'),
    buildingId: text('building_id'),
    category: text('category').notNull(),
    agentMode: text('agent_mode').notNull(),
    priority: integer('priority').notNull(),
    slaRisk: text('sla_risk').notNull(),
    slaDueAt: text('sla_due_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.caseId] }),
    foreignKey({
      name: 'case_snapshots_tenant_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    check('case_snapshots_version_check', sql`${t.version} > 0`),
    index('case_snapshots_property_idx').on(t.tenantId, t.propertyId, t.updatedAt, t.caseId),
    index('case_snapshots_building_idx').on(t.tenantId, t.buildingId, t.updatedAt, t.caseId),
    index('case_snapshots_queue_idx').on(t.tenantId, t.team, t.state, t.updatedAt, t.caseId),
  ],
);

export const caseHistory = pgTable(
  'case_history',
  {
    tenantId: text('tenant_id').notNull(),
    caseId: text('case_id').notNull(),
    seq: integer('seq').notNull(),
    record: jsonb('record').$type<OperationsEvent>().notNull(),
    previousHash: text('previous_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.caseId, t.seq] }),
    check('case_history_seq_check', sql`${t.seq} > 0`),
    foreignKey({
      name: 'case_history_tenant_id_case_id_fkey',
      columns: [t.tenantId, t.caseId],
      foreignColumns: [caseSnapshots.tenantId, caseSnapshots.caseId],
    }),
  ],
);

/** Transactional handoff to W3b's scheduler/worker; no in-process timers or adapter calls. */
export const caseWorkOutbox = pgTable(
  'case_work_outbox',
  {
    tenantId: text('tenant_id').notNull(),
    key: text('key').notNull(),
    caseId: text('case_id').notNull(),
    version: integer('version').notNull(),
    kind: text('kind').$type<'next_event' | 'execute_action' | 'reconcile_action'>().notNull(),
    dueAt: text('due_at').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<'pending' | 'dispatched' | 'cancelled'>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.key] }),
    foreignKey({
      name: 'case_work_outbox_tenant_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    check(
      'case_work_outbox_kind_check',
      sql`${t.kind} IN ('next_event', 'execute_action', 'reconcile_action')`,
    ),
    check(
      'case_work_outbox_status_check',
      sql`${t.status} IN ('pending', 'dispatched', 'cancelled')`,
    ),
    index('case_work_outbox_due_idx').on(t.tenantId, t.status, t.dueAt),
  ],
);

/** The unique problem-to-case membership is enforced in SQL, not by a process-local map. */
export const caseProblems = pgTable(
  'case_problems',
  {
    tenantId: text('tenant_id').notNull(),
    problemId: text('problem_id').notNull(),
    caseId: text('case_id').notNull(),
    reservationId: text('reservation_id'),
    problem: jsonb('problem').$type<Problem>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.problemId] }),
    foreignKey({
      name: 'case_problems_tenant_id_case_id_fkey',
      columns: [t.tenantId, t.caseId],
      foreignColumns: [caseSnapshots.tenantId, caseSnapshots.caseId],
    }),
    index('case_problems_reservation_idx').on(t.tenantId, t.reservationId, t.caseId),
  ],
);

/** Indexed action identity port, maintained atomically with case snapshots. */
export const caseActions = pgTable(
  'case_actions',
  {
    tenantId: text('tenant_id').notNull(),
    actionId: text('action_id').notNull(),
    caseId: text('case_id').notNull(),
    providerKey: text('provider_key').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.actionId] }),
    index('case_actions_provider_idx').on(t.tenantId, t.providerKey),
  ],
);
