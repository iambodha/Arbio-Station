import type { Problem } from '@arbio-station/contracts';
import type { OperationsEvent, OperationsSnapshot } from '@arbio-station/tickets';
import { index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

/** Owned migration: cases/migrations/0031_cases.sql. W1 registers it in the migration journal. */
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
  (t) => [primaryKey({ columns: [t.tenantId, t.caseId, t.seq] })],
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
    index('case_problems_reservation_idx').on(t.tenantId, t.reservationId, t.caseId),
  ],
);
