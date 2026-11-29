import type {
  AgentRun,
  AgentRunStep,
  AgentStreamEvent,
  ConversationTurn,
  EvidenceItem,
} from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import {
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
} from 'drizzle-orm/pg-core';

/**
 * Durable agent runs (O-002 / ADR 0005 "202 = durably accepted"). Migration:
 * drizzle/0005_agent_runs.sql (drizzle-kit reads this file; see drizzle.config.ts).
 * `run` is the full contract AgentRun; the other columns are copies for querying.
 */
export const agentRuns = pgTable(
  'agent_runs',
  {
    runId: text('run_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    caseId: text('case_id'),
    status: text('status').notNull(),
    triggerKind: text('trigger_kind').notNull(),
    /** `<kind>:<id>` of run.requestedBy (copilot streams filter by requester). */
    requestedBy: text('requested_by').notNull(),
    createdAt: text('created_at').notNull(),
    run: jsonb('run').$type<AgentRun>().notNull(),
    evidence: jsonb('evidence').$type<EvidenceItem[]>().notNull().default(sql`'[]'::jsonb`),
  },
  (t) => [
    index('agent_runs_tenant_case_idx').on(t.tenantId, t.caseId, t.createdAt),
    index('agent_runs_status_idx').on(t.status, t.createdAt),
  ],
);

export const agentRunSteps = pgTable(
  'agent_run_steps',
  {
    runId: text('run_id')
      .notNull()
      .references(() => agentRuns.runId),
    seq: integer('seq').notNull(),
    step: jsonb('step').$type<AgentRunStep>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
);

/** Stream frames of every run in one append order (`position`), so a stream may span runs. */
export const agentRunFrames = pgTable(
  'agent_run_frames',
  {
    position: bigserial('position', { mode: 'number' }).primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => agentRuns.runId),
    /** The frame's id = its stream cursor (`<runId>:<seq>`). */
    frameId: text('frame_id').notNull(),
    frame: jsonb('frame').$type<AgentStreamEvent>().notNull(),
  },
  (t) => [
    unique('agent_run_frames_frame_id_unique').on(t.frameId),
    index('agent_run_frames_run_idx').on(t.runId, t.position),
  ],
);

/**
 * The case copilot transcript (staff_copilot conversation per staff member and case) until the
 * `conversations` module owns it. A staff turn is inserted before its run starts (the unique
 * key makes acceptance of a clientMessageId atomic) and gets `run_id` once the run exists.
 */
export const agentCopilotTurns = pgTable(
  'agent_copilot_turns',
  {
    position: bigserial('position', { mode: 'number' }).primaryKey(),
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    turnId: text('turn_id').notNull(),
    runId: text('run_id'),
    turn: jsonb('turn').$type<ConversationTurn>().notNull(),
  },
  (t) => [
    unique('agent_copilot_turns_turn_unique').on(t.tenantId, t.conversationId, t.turnId),
    index('agent_copilot_turns_conversation_idx').on(t.tenantId, t.conversationId, t.position),
  ],
);
