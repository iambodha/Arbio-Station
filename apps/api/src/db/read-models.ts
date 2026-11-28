import {
  actorTypeOf,
  type BuildingView,
  BuildingViewSchema,
  type DecisionCard,
  DecisionCardSchema,
  type DomainEvent,
  IsoSchema,
  NextActorSchema,
  PRIORITY_RANK,
  type Priority,
  PrioritySchema,
  TeamIdSchema,
  TicketKindSchema,
} from '@arbio-station/tickets';
import { type AnyColumn, and, asc, desc, eq, inArray, lt, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './client.js';
import {
  approvalsWaiting,
  auditTrail,
  buildingView,
  projectionCheckpoints,
  teamQueue,
  ticketTree,
} from './schema.js';

/**
 * Typed repository functions for the read tables. No domain logic: the projector (written at
 * integration) decides what goes in; these validate shapes with Zod on the way in and out.
 * Instants are ISO strings at this boundary, timestamptz in the database.
 */

const toDate = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));
const toIso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

/** Ordering by priority (urgent first), then due time (earliest first, none last). */
const priorityOrder = (column: AnyColumn): SQL =>
  sql`case ${column} ${sql.join(
    (Object.entries(PRIORITY_RANK) as [Priority, number][]).map(
      ([p, rank]) => sql`when ${p} then ${rank}`,
    ),
    sql` `,
  )} else -1 end desc`;

// ---------------------------------------------------------------------------------------------
// ticket_tree
// ---------------------------------------------------------------------------------------------

export const TicketTreeRowSchema = z.object({
  ticketId: z.string().min(1),
  streamId: z.string().min(1),
  kind: TicketKindSchema,
  parentId: z.string().nullable(),
  title: z.string(),
  status: z.string().min(1),
  priority: PrioritySchema,
  owningTeam: TeamIdSchema,
  assignee: z.string().nullable(),
  dueAt: IsoSchema.nullable(),
  nextActor: NextActorSchema.nullable(),
  buildingId: z.string().nullable(),
  /** The projected ticket (case or subticket) as JSON, for GET /tickets/:id. */
  snapshot: z.json(),
  updatedAt: IsoSchema,
});
export type TicketTreeRow = z.infer<typeof TicketTreeRowSchema>;

const ticketTreeFromDb = (r: typeof ticketTree.$inferSelect): TicketTreeRow =>
  TicketTreeRowSchema.parse({ ...r, dueAt: toIso(r.dueAt), updatedAt: r.updatedAt.toISOString() });

export const upsertTicketTreeRows = async (db: Db, rows: readonly TicketTreeRow[]) => {
  if (rows.length === 0) return;
  const values = rows.map((row) => {
    const r = TicketTreeRowSchema.parse(row);
    return { ...r, dueAt: toDate(r.dueAt), updatedAt: new Date(r.updatedAt) };
  });
  await db
    .insert(ticketTree)
    .values(values)
    .onConflictDoUpdate({
      target: ticketTree.ticketId,
      set: {
        streamId: sql`excluded.stream_id`,
        kind: sql`excluded.kind`,
        parentId: sql`excluded.parent_id`,
        title: sql`excluded.title`,
        status: sql`excluded.status`,
        priority: sql`excluded.priority`,
        owningTeam: sql`excluded.owning_team`,
        assignee: sql`excluded.assignee`,
        dueAt: sql`excluded.due_at`,
        nextActor: sql`excluded.next_actor`,
        buildingId: sql`excluded.building_id`,
        snapshot: sql`excluded.snapshot`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
};

export const getTicketTreeRow = async (db: Db, ticketId: string): Promise<TicketTreeRow | null> => {
  const [row] = await db.select().from(ticketTree).where(eq(ticketTree.ticketId, ticketId));
  return row ? ticketTreeFromDb(row) : null;
};

/** Direct children (subtickets and child cases), urgent first. */
export const listTicketChildren = async (db: Db, parentId: string): Promise<TicketTreeRow[]> =>
  (
    await db
      .select()
      .from(ticketTree)
      .where(eq(ticketTree.parentId, parentId))
      .orderBy(priorityOrder(ticketTree.priority), asc(ticketTree.dueAt))
  ).map(ticketTreeFromDb);

export const listTicketsByBuilding = async (db: Db, buildingId: string): Promise<TicketTreeRow[]> =>
  (
    await db
      .select()
      .from(ticketTree)
      .where(eq(ticketTree.buildingId, buildingId))
      .orderBy(priorityOrder(ticketTree.priority), asc(ticketTree.dueAt))
  ).map(ticketTreeFromDb);

export const deleteTicketTreeRow = async (db: Db, ticketId: string): Promise<void> => {
  await db.delete(ticketTree).where(eq(ticketTree.ticketId, ticketId));
};

// ---------------------------------------------------------------------------------------------
// team_queue
// ---------------------------------------------------------------------------------------------

export const TeamQueueEntrySchema = z.object({
  team: TeamIdSchema,
  ticketId: z.string().min(1),
  streamId: z.string().min(1),
  kind: TicketKindSchema,
  title: z.string(),
  status: z.string().min(1),
  priority: PrioritySchema,
  assignee: z.string().nullable(),
  dueAt: IsoSchema.nullable(),
  nextActor: NextActorSchema,
  buildingId: z.string().nullable(),
  updatedAt: IsoSchema,
});
export type TeamQueueEntry = z.infer<typeof TeamQueueEntrySchema>;

/** Replaces every queue entry of one ticket (a ticket can move between team queues). */
export const replaceTeamQueueEntries = async (
  db: Db,
  ticketId: string,
  entries: readonly TeamQueueEntry[],
): Promise<void> => {
  const values = entries.map((entry) => {
    const e = TeamQueueEntrySchema.parse(entry);
    if (e.ticketId !== ticketId) throw new Error('team queue entry for another ticket');
    return { ...e, dueAt: toDate(e.dueAt), updatedAt: new Date(e.updatedAt) };
  });
  await db.transaction(async (tx) => {
    await tx.delete(teamQueue).where(eq(teamQueue.ticketId, ticketId));
    if (values.length > 0) await tx.insert(teamQueue).values(values);
  });
};

/** A team's queue: urgent first, then earliest due. */
export const listTeamQueue = async (db: Db, team: string): Promise<TeamQueueEntry[]> =>
  (
    await db
      .select()
      .from(teamQueue)
      .where(eq(teamQueue.team, team))
      .orderBy(priorityOrder(teamQueue.priority), asc(teamQueue.dueAt))
  ).map((r) =>
    TeamQueueEntrySchema.parse({
      ...r,
      dueAt: toIso(r.dueAt),
      updatedAt: r.updatedAt.toISOString(),
    }),
  );

// ---------------------------------------------------------------------------------------------
// approvals_waiting (decision cards waiting for a human)
// ---------------------------------------------------------------------------------------------

export type ApproverKind = DecisionCard['requiredApprover']['kind'];

export const upsertApprovalWaiting = async (
  db: Db,
  input: { readonly card: DecisionCard; readonly streamId: string; readonly updatedAt: string },
): Promise<void> => {
  const card = DecisionCardSchema.parse(input.card);
  const approver = card.requiredApprover;
  const row = {
    cardId: card.id,
    ticketId: card.ticketId,
    streamId: z.string().min(1).parse(input.streamId),
    buildingId: card.buildingId,
    approverKind: approver.kind,
    approverTeam: approver.kind === 'team' || approver.kind === 'team_lead' ? approver.team : null,
    priority: card.priority,
    deadline: toDate(card.deadline),
    card,
    createdAt: new Date(card.createdAt),
    updatedAt: new Date(IsoSchema.parse(input.updatedAt)),
  };
  await db
    .insert(approvalsWaiting)
    .values(row)
    .onConflictDoUpdate({
      target: approvalsWaiting.cardId,
      set: {
        ticketId: row.ticketId,
        streamId: row.streamId,
        buildingId: row.buildingId,
        approverKind: row.approverKind,
        approverTeam: row.approverTeam,
        priority: row.priority,
        deadline: row.deadline,
        card: row.card,
        updatedAt: row.updatedAt,
      },
    });
};

export const removeApprovalWaiting = async (db: Db, cardId: string): Promise<void> => {
  await db.delete(approvalsWaiting).where(eq(approvalsWaiting.cardId, cardId));
};

/** Replaces the whole table with the cards waiting now (the projector rebuilds it each run). */
export const replaceApprovalsWaiting = async (
  db: Db,
  input: readonly { readonly card: DecisionCard; readonly streamId: string }[],
  updatedAt: string,
): Promise<void> => {
  const rows = input.map(({ card: raw, streamId }) => {
    const card = DecisionCardSchema.parse(raw);
    const approver = card.requiredApprover;
    return {
      cardId: card.id,
      ticketId: card.ticketId,
      streamId: z.string().min(1).parse(streamId),
      buildingId: card.buildingId,
      approverKind: approver.kind,
      approverTeam:
        approver.kind === 'team' || approver.kind === 'team_lead' ? approver.team : null,
      priority: card.priority,
      deadline: toDate(card.deadline),
      card,
      createdAt: new Date(card.createdAt),
      updatedAt: new Date(IsoSchema.parse(updatedAt)),
    };
  });
  await db.transaction(async (tx) => {
    await tx.delete(approvalsWaiting);
    if (rows.length > 0) await tx.insert(approvalsWaiting).values(rows);
  });
};

export interface ApprovalFilter {
  /** Cards whose approver is one of these teams (team or team_lead approvers). */
  readonly teams?: readonly string[];
  readonly kinds?: readonly ApproverKind[];
}

/** Waiting cards, urgent first, then earliest deadline. Filtering by role is the caller's job. */
export const listApprovalsWaiting = async (
  db: Db,
  filter: ApprovalFilter = {},
): Promise<DecisionCard[]> => {
  const conditions: SQL[] = [];
  if (filter.teams) conditions.push(inArray(approvalsWaiting.approverTeam, [...filter.teams]));
  if (filter.kinds) conditions.push(inArray(approvalsWaiting.approverKind, [...filter.kinds]));
  const rows = await db
    .select({ card: approvalsWaiting.card })
    .from(approvalsWaiting)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(priorityOrder(approvalsWaiting.priority), asc(approvalsWaiting.deadline));
  return rows.map((r) => DecisionCardSchema.parse(r.card));
};

// ---------------------------------------------------------------------------------------------
// building_view
// ---------------------------------------------------------------------------------------------

export const upsertBuildingView = async (db: Db, view: BuildingView): Promise<void> => {
  const v = BuildingViewSchema.parse(view);
  const updatedAt = new Date(v.generatedAt);
  await db
    .insert(buildingView)
    .values({ buildingId: v.buildingId, snapshot: v, updatedAt })
    .onConflictDoUpdate({ target: buildingView.buildingId, set: { snapshot: v, updatedAt } });
};

export const getBuildingView = async (db: Db, buildingId: string): Promise<BuildingView | null> => {
  const [row] = await db.select().from(buildingView).where(eq(buildingView.buildingId, buildingId));
  return row ? BuildingViewSchema.parse(row.snapshot) : null;
};

export const listBuildingViews = async (db: Db): Promise<BuildingView[]> =>
  (await db.select().from(buildingView).orderBy(asc(buildingView.buildingId))).map((r) =>
    BuildingViewSchema.parse(r.snapshot),
  );

// ---------------------------------------------------------------------------------------------
// audit_trail
// ---------------------------------------------------------------------------------------------

export const AuditRowSchema = z.object({
  position: z.number().int().positive(),
  streamId: z.string().min(1),
  ticketId: z.string().nullable(),
  buildingId: z.string().nullable(),
  actorType: z.enum(['staff', 'guest', 'agent', 'system', 'external']),
  actorId: z.string().nullable(),
  sessionId: z.string().nullable(),
  mfaVerified: z.boolean(),
  approvedBy: z.string().nullable(),
  eventType: z.string().min(1),
  occurredAt: IsoSchema,
});
export type AuditRow = z.infer<typeof AuditRowSchema>;

/** The ticket an event is about: payload ticket/subticket id if present, else the stream root. */
const ticketIdOf = (event: DomainEvent): string | null => {
  if (!('caseId' in event)) return null;
  const payload: object = event.payload;
  if ('ticketId' in payload && typeof payload.ticketId === 'string') return payload.ticketId;
  if ('subticketId' in payload && typeof payload.subticketId === 'string') {
    return payload.subticketId;
  }
  return event.caseId;
};

/**
 * One audit row from a stored event. buildingId comes from the projector (it knows the case's
 * building); ticketId defaults to the payload's ticket/subticket id, else the stream root.
 */
export const auditRowFromEvent = (
  position: number,
  event: DomainEvent,
  refs: { readonly ticketId?: string | null; readonly buildingId?: string | null } = {},
): AuditRow =>
  AuditRowSchema.parse({
    position,
    streamId: 'caseId' in event ? event.caseId : event.streamId,
    ticketId: refs.ticketId === undefined ? ticketIdOf(event) : refs.ticketId,
    buildingId: refs.buildingId ?? null,
    actorType: actorTypeOf(event.source),
    actorId: event.actorId,
    sessionId: event.sessionId,
    mfaVerified: event.mfaVerified,
    approvedBy: event.approvedBy,
    eventType: event.type,
    occurredAt: new Date(event.occurredAt).toISOString(),
  });

/** Idempotent: re-projecting the same positions inserts nothing new. */
export const insertAuditRows = async (db: Db, rows: readonly AuditRow[]): Promise<void> => {
  if (rows.length === 0) return;
  const values = rows.map((row) => {
    const r = AuditRowSchema.parse(row);
    return { ...r, occurredAt: new Date(r.occurredAt) };
  });
  await db.insert(auditTrail).values(values).onConflictDoNothing({ target: auditTrail.position });
};

export interface AuditQuery {
  readonly ticketId?: string;
  readonly actorId?: string;
  readonly buildingId?: string;
  readonly streamId?: string;
  /** Pagination: only rows with position < beforePosition. */
  readonly beforePosition?: number;
  readonly limit?: number;
}

/** Newest first. */
export const listAudit = async (db: Db, query: AuditQuery): Promise<AuditRow[]> => {
  const conditions: SQL[] = [];
  // A ticket's trail includes its subtickets: rows of the ticket, or of its own stream.
  if (query.ticketId !== undefined) {
    const own = or(
      eq(auditTrail.ticketId, query.ticketId),
      eq(auditTrail.streamId, query.ticketId),
    );
    if (own) conditions.push(own);
  }
  if (query.actorId !== undefined) conditions.push(eq(auditTrail.actorId, query.actorId));
  if (query.buildingId !== undefined) conditions.push(eq(auditTrail.buildingId, query.buildingId));
  if (query.streamId !== undefined) conditions.push(eq(auditTrail.streamId, query.streamId));
  if (query.beforePosition !== undefined) {
    conditions.push(lt(auditTrail.position, query.beforePosition));
  }
  const rows = await db
    .select()
    .from(auditTrail)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditTrail.position))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 500));
  return rows.map((r) => AuditRowSchema.parse({ ...r, occurredAt: r.occurredAt.toISOString() }));
};

// ---------------------------------------------------------------------------------------------
// projection_checkpoints
// ---------------------------------------------------------------------------------------------

export const getCheckpoint = async (db: Db, name: string): Promise<number> => {
  const [row] = await db
    .select({ position: projectionCheckpoints.position })
    .from(projectionCheckpoints)
    .where(eq(projectionCheckpoints.name, name));
  return row?.position ?? 0;
};

export const setCheckpoint = async (
  db: Db,
  name: string,
  position: number,
  at: Date,
): Promise<void> => {
  await db
    .insert(projectionCheckpoints)
    .values({ name, position, updatedAt: at })
    .onConflictDoUpdate({ target: projectionCheckpoints.name, set: { position, updatedAt: at } });
};
