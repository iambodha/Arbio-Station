import type {
  Conversation,
  ConversationCapabilities,
  ConversationStreamEvent,
  ConversationTurn,
  DeliveryEvent,
  Handoff,
} from '@arbio-station/contracts';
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
import { conversations } from '../db/evidence-schema.js';
import type { SubmitTurnRequest, TurnAck } from './types.js';

/**
 * Operational state of live conversations (migration drizzle/0011_conversations.sql). The
 * transcript itself is evidence and lives in W1's `conversations` / `conversation_turns` (D-003:
 * one model for historical and live turns); these tables hold what only the live channel needs:
 * the credential-derived scope, idempotency receipts (TurnAck replay), the guest-safe stream log
 * (cursor = seq, append-only for the app role), case links and playback receipts. Turn text is
 * stored only after the SEC-005 secret scrub.
 */

/** Processing state of an accepted guest turn (central interpretation → intake → planner). */
export type TurnProcessing = 'none' | 'done' | 'failed';

/** A held "should I pass this to the team?" proposal (confirm-before-case conversations). */
export interface PendingProposal {
  readonly turnId: string;
  readonly revision: number;
  readonly askedAt: string;
  readonly report?: SubmitTurnRequest['report'];
}

export const conversationSessions = pgTable(
  'conversation_sessions',
  {
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    status: text('status').notNull(),
    /** Authoritative scope (from the credential): the guest's reservation, if verified. */
    reservationId: text('reservation_id'),
    conversation: jsonb('conversation').$type<Conversation>().notNull(),
    capabilities: jsonb('capabilities').$type<ConversationCapabilities>().notNull(),
    /** Who may use the conversation besides its scope (e.g. the starting service key). */
    startedByKey: text('started_by_key').notNull(),
    confirmBeforeCase: integer('confirm_before_case').notNull().default(0),
    pending: jsonb('pending').$type<PendingProposal>(),
    handoff: jsonb('handoff').$type<Handoff>(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId] }),
    foreignKey({
      name: 'conversation_sessions_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }),
    index('conversation_sessions_reservation_idx').on(t.tenantId, t.reservationId, t.createdAt),
  ],
);

/** Which cases a conversation contributes to (workspace transcript lookup by case). */
export const conversationCases = pgTable(
  'conversation_cases',
  {
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    caseId: text('case_id').notNull(),
    problemId: text('problem_id'),
    linkedAt: text('linked_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId, t.caseId] }),
    foreignKey({
      name: 'conversation_cases_session_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversationSessions.tenantId, conversationSessions.conversationId],
    }),
    index('conversation_cases_case_idx').on(t.tenantId, t.caseId),
  ],
);

/** One receipt per accepted turn revision (Idempotency-Key = "<turnId>:<revision>"). */
export const conversationTurnReceipts = pgTable(
  'conversation_turn_receipts',
  {
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    turnId: text('turn_id').notNull(),
    revision: integer('revision').notNull(),
    /** sha256 of the submitted body: the same key with another body is idempotency_key_reused. */
    bodyHash: text('body_hash').notNull(),
    turn: jsonb('turn').$type<ConversationTurn>().notNull(),
    ack: jsonb('ack').$type<TurnAck>(),
    processing: text('processing').$type<TurnProcessing>().notNull(),
    acceptedAt: text('accepted_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId, t.turnId, t.revision] }),
    check('conversation_turn_receipts_revision_check', sql`${t.revision} > 0`),
    foreignKey({
      name: 'conversation_turn_receipts_session_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversationSessions.tenantId, conversationSessions.conversationId],
    }),
    index('conversation_turn_receipts_order_idx').on(t.tenantId, t.conversationId, t.acceptedAt),
  ],
);

/** The conversation stream (ConversationStreamEvent frames); cursor = seq. Append-only. */
export const conversationEvents = pgTable(
  'conversation_events',
  {
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    frame: jsonb('frame').$type<ConversationStreamEvent>().notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId, t.seq] }),
    check('conversation_events_seq_check', sql`${t.seq} > 0`),
    foreignKey({
      name: 'conversation_events_session_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversationSessions.tenantId, conversationSessions.conversationId],
    }),
  ],
);

/** Playback receipts: "generated" vs "the guest heard it" (one row per utterance + state). */
export const conversationDeliveries = pgTable(
  'conversation_deliveries',
  {
    tenantId: text('tenant_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    utteranceId: text('utterance_id').notNull(),
    state: text('state').notNull(),
    delivery: jsonb('delivery').$type<DeliveryEvent>().notNull(),
    recordedAt: text('recorded_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.conversationId, t.utteranceId, t.state] }),
    foreignKey({
      name: 'conversation_deliveries_session_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversationSessions.tenantId, conversationSessions.conversationId],
    }),
  ],
);
