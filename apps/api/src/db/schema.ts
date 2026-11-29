import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

/**
 * Database schema (Drizzle). Self-contained on purpose: drizzle-kit loads this file on its
 * own, so it imports nothing from the case core. Enum-like columns are text with CHECK
 * constraints; the values mirror the frozen core enums.
 *
 * Migrations are generated into ../../drizzle with `pnpm db:generate` and committed. The
 * append-only rules for `events` (trigger + GRANTs) live in a hand-written migration there.
 */

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// ---------------------------------------------------------------------------------------------
// Event log (append-only, hash-chained)
// ---------------------------------------------------------------------------------------------

/**
 * One row per event. `payload` is the full event as validated by DomainEventSchema; the other
 * columns are copies of envelope fields for querying (verifyChain checks they still match).
 * hash = sha256(prev_hash + canonicalJson(payload)); one global chain ordered by position.
 */
export const events = pgTable(
  'events',
  {
    position: bigserial('position', { mode: 'number' }).primaryKey(),
    streamId: text('stream_id').notNull(),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull(),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    sessionId: text('session_id'),
    mfaVerified: boolean('mfa_verified').notNull(),
    approvedBy: text('approved_by'),
    occurredAt: tz('occurred_at').notNull(),
    recordedAt: tz('recorded_at').notNull().defaultNow(),
    prevHash: char('prev_hash', { length: 64 }).notNull(),
    hash: char('hash', { length: 64 }).notNull(),
  },
  (t) => [
    unique('events_stream_seq_unique').on(t.streamId, t.seq),
    unique('events_hash_unique').on(t.hash),
    /** A linear chain: no two rows may claim the same predecessor (no forks). */
    unique('events_prev_hash_unique').on(t.prevHash),
    index('events_occurred_at_idx').on(t.occurredAt),
    check('events_seq_positive', sql`${t.seq} > 0`),
    check(
      'events_actor_type_check',
      sql`${t.actorType} in ('staff', 'guest', 'agent', 'system', 'external')`,
    ),
    check('events_hash_format', sql`${t.hash} ~ '^[0-9a-f]{64}$'`),
    check('events_prev_hash_format', sql`${t.prevHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Personal data: referenced by id, never copied into events
// ---------------------------------------------------------------------------------------------

export const PERSONAL_DATA_KINDS = ['guest_name', 'guest_email', 'guest_phone'] as const;

export const personalData = pgTable(
  'personal_data',
  {
    id: text('id').primaryKey(),
    reservationId: text('reservation_id').notNull(),
    kind: text('kind', { enum: PERSONAL_DATA_KINDS }).notNull(),
    value: text('value').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('personal_data_reservation_kind_unique').on(t.reservationId, t.kind),
    check(
      'personal_data_kind_check',
      sql`${t.kind} in ('guest_name', 'guest_email', 'guest_phone')`,
    ),
  ],
);

// ---------------------------------------------------------------------------------------------
// Read tables (projections). Written by the projector, never by request handlers directly.
// ---------------------------------------------------------------------------------------------

export const ticketTree = pgTable(
  'ticket_tree',
  {
    ticketId: text('ticket_id').primaryKey(),
    streamId: text('stream_id').notNull(),
    kind: text('kind', { enum: ['incident', 'case', 'subticket'] }).notNull(),
    parentId: text('parent_id'),
    title: text('title').notNull(),
    status: text('status').notNull(),
    priority: text('priority', { enum: ['urgent', 'high', 'medium', 'low'] }).notNull(),
    owningTeam: text('owning_team').notNull(),
    assignee: text('assignee'),
    dueAt: tz('due_at'),
    nextActor: jsonb('next_actor').$type<unknown>(),
    buildingId: text('building_id'),
    snapshot: jsonb('snapshot').$type<unknown>().notNull(),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    index('ticket_tree_stream_idx').on(t.streamId),
    index('ticket_tree_parent_idx').on(t.parentId),
    index('ticket_tree_building_idx').on(t.buildingId),
    index('ticket_tree_team_idx').on(t.owningTeam),
    check('ticket_tree_kind_check', sql`${t.kind} in ('incident', 'case', 'subticket')`),
    check('ticket_tree_priority_check', sql`${t.priority} in ('urgent', 'high', 'medium', 'low')`),
  ],
);

export const teamQueue = pgTable(
  'team_queue',
  {
    team: text('team').notNull(),
    ticketId: text('ticket_id').notNull(),
    streamId: text('stream_id').notNull(),
    kind: text('kind', { enum: ['incident', 'case', 'subticket'] }).notNull(),
    title: text('title').notNull(),
    status: text('status').notNull(),
    priority: text('priority', { enum: ['urgent', 'high', 'medium', 'low'] }).notNull(),
    assignee: text('assignee'),
    dueAt: tz('due_at'),
    nextActor: jsonb('next_actor').$type<unknown>().notNull(),
    buildingId: text('building_id'),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'team_queue_pk', columns: [t.team, t.ticketId] }),
    index('team_queue_ticket_idx').on(t.ticketId),
  ],
);

export const approvalsWaiting = pgTable(
  'approvals_waiting',
  {
    cardId: text('card_id').primaryKey(),
    ticketId: text('ticket_id').notNull(),
    streamId: text('stream_id').notNull(),
    buildingId: text('building_id'),
    /** ApproverSchema kind: none | team | team_lead | finops_and_senior. */
    approverKind: text('approver_kind').notNull(),
    /** Team for team / team_lead approvers; null otherwise. */
    approverTeam: text('approver_team'),
    priority: text('priority', { enum: ['urgent', 'high', 'medium', 'low'] }).notNull(),
    deadline: tz('deadline'),
    card: jsonb('card').$type<unknown>().notNull(),
    createdAt: tz('created_at').notNull(),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    index('approvals_waiting_team_idx').on(t.approverTeam),
    index('approvals_waiting_ticket_idx').on(t.ticketId),
  ],
);

export const buildingView = pgTable('building_view', {
  buildingId: text('building_id').primaryKey(),
  snapshot: jsonb('snapshot').$type<unknown>().notNull(),
  updatedAt: tz('updated_at').notNull(),
});

/** Who did what and when, one row per event (no payloads, no personal data). */
export const auditTrail = pgTable(
  'audit_trail',
  {
    position: bigint('position', { mode: 'number' })
      .primaryKey()
      .references(() => events.position),
    streamId: text('stream_id').notNull(),
    ticketId: text('ticket_id'),
    buildingId: text('building_id'),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    sessionId: text('session_id'),
    mfaVerified: boolean('mfa_verified').notNull(),
    approvedBy: text('approved_by'),
    eventType: text('event_type').notNull(),
    occurredAt: tz('occurred_at').notNull(),
  },
  (t) => [
    index('audit_trail_ticket_idx').on(t.ticketId),
    index('audit_trail_actor_idx').on(t.actorId),
    index('audit_trail_building_idx').on(t.buildingId),
    index('audit_trail_stream_idx').on(t.streamId),
  ],
);

/**
 * Intake log: one row per accepted intake (idempotency) and the inputs the station must replay
 * after a restart that are not events: occupancy changes and cleaning-plan changes, and the
 * detector findings already handled (a finding attached to an existing case has no origin key).
 * Payloads hold resource ids and dates only (no names, no free text from guests, no codes);
 * other intakes store only their key and the ticket they landed on.
 */
export const INTAKE_KINDS = [
  'guest_case',
  'intent',
  'external_event',
  'occupancy_change',
  'job_change',
  'detector',
  /** A guest token issued to the voice server for a verified conversation (audit receipt). */
  'guest_token',
] as const;

export const intakeLog = pgTable(
  'intake_log',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    key: text('key').notNull(),
    kind: text('kind', { enum: INTAKE_KINDS }).notNull(),
    ticketId: text('ticket_id'),
    payload: jsonb('payload').$type<unknown>(),
    receivedAt: tz('received_at').notNull(),
  },
  (t) => [
    unique('intake_log_key_unique').on(t.key),
    check(
      'intake_log_kind_check',
      sql`${t.kind} in ('guest_case', 'intent', 'external_event', 'occupancy_change', 'job_change', 'detector', 'guest_token')`,
    ),
  ],
);

/** Where each projector stopped (events.position), so projections can resume. */
export const projectionCheckpoints = pgTable('projection_checkpoints', {
  name: text('name').primaryKey(),
  position: bigint('position', { mode: 'number' }).notNull(),
  updatedAt: tz('updated_at').notNull(),
});

// ---------------------------------------------------------------------------------------------
// Better Auth tables. JS keys are Better Auth field names (the drizzle adapter addresses
// columns by them); SQL names are snake_case. team / role / senior / staffId / mfaVerified are
// additional fields with input: false, so no client request can set them.
// ---------------------------------------------------------------------------------------------

export const user = pgTable(
  'auth_user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique('auth_user_email_unique'),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
    twoFactorEnabled: boolean('two_factor_enabled').default(false),
    team: text('team'),
    role: text('role', { enum: ['member', 'lead'] })
      .notNull()
      .default('member'),
    senior: boolean('senior').notNull().default(false),
    staffId: text('staff_id').unique('auth_user_staff_id_unique'),
    /** The staff member's tenant (workspace); every /v1 request of theirs runs in it. */
    tenantId: text('tenant_id'),
  },
  (t) => [check('auth_user_role_check', sql`${t.role} in ('member', 'lead')`)],
);

export const session = pgTable(
  'auth_session',
  {
    id: text('id').primaryKey(),
    expiresAt: tz('expires_at').notNull(),
    token: text('token').notNull().unique('auth_session_token_unique'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** True only for sessions created by a successful TOTP verification. */
    mfaVerified: boolean('mfa_verified').notNull().default(false),
  },
  (t) => [index('auth_session_user_idx').on(t.userId)],
);

export const account = pgTable(
  'auth_account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: tz('access_token_expires_at'),
    refreshTokenExpiresAt: tz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('auth_account_user_idx').on(t.userId)],
);

export const verification = pgTable(
  'auth_verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: tz('expires_at').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('auth_verification_identifier_idx').on(t.identifier)],
);

export const twoFactor = pgTable(
  'auth_two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: tz('locked_until'),
  },
  (t) => [
    index('auth_two_factor_user_idx').on(t.userId),
    index('auth_two_factor_secret_idx').on(t.secret),
  ],
);

/** The Better Auth model map for the drizzle adapter (keys are Better Auth model names). */
export const authSchema = { user, session, account, verification, twoFactor };
