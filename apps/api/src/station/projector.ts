import {
  type ArbioDataSource,
  buildBuildingView,
  buildDecisionCards,
  type Case,
  type CoreConfig,
  type DecisionCard,
  type DomainEvent,
  isTerminal,
  type Job,
  POLICY_STREAM_ID,
  STATION_STREAM_ID,
  type StaffActor,
  type Subticket,
  streamIdOf,
} from '@arbio-station/tickets';
import type { Db } from '../db/client.js';
import {
  type AuditRow,
  auditRowFromEvent,
  getCheckpoint,
  insertAuditRows,
  replaceApprovalsWaiting,
  replaceTeamQueueEntries,
  setCheckpoint,
  type TeamQueueEntry,
  type TicketTreeRow,
  upsertBuildingView,
  upsertTicketTreeRows,
} from '../db/read-models.js';
import type { PostgresEventStore } from '../store/postgres-event-store.js';
import type { StreamNotice } from '../stream/bus.js';

export const PROJECTOR = 'station';

export interface ProjectionInput {
  readonly db: Db;
  readonly store: PostgresEventStore<DomainEvent>;
  /** Every ticket (all streams), replayed after the new events. */
  readonly tickets: () => Promise<readonly Case[]>;
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly config: CoreConfig;
  readonly now: Date;
  /** Every staff member whose cards count as "waiting for approval". */
  readonly approvers: readonly StaffActor[];
  /** Also rebuild the time-dependent views (cards, buildings) when no event is new. */
  readonly refresh?: boolean;
}

export interface ProjectionResult {
  readonly notices: readonly StreamNotice[];
  readonly position: number;
}

/** JSON copy (drops undefined), as stored in jsonb. */
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const rootRow = (c: Case): TicketTreeRow => ({
  ticketId: c.id,
  streamId: c.id,
  kind: c.ticketKind,
  parentId: c.parentId,
  title: c.title,
  status: c.status,
  priority: c.priority,
  owningTeam: c.owningTeam,
  assignee: c.assignee,
  dueAt: c.dueAt,
  nextActor: c.nextActor,
  buildingId: c.refs.buildingId,
  snapshot: json(c),
  updatedAt: c.updatedAt,
});

const subticketRow = (c: Case, s: Subticket): TicketTreeRow => ({
  ticketId: s.id,
  streamId: c.id,
  kind: 'subticket',
  parentId: c.id,
  title: s.description,
  status: s.status,
  priority: s.priority,
  owningTeam: s.owningTeam,
  assignee: s.assignee,
  dueAt: s.dueAt,
  nextActor: s.nextActor,
  buildingId: c.refs.buildingId,
  snapshot: json(s),
  updatedAt: c.updatedAt,
});

const SUBTICKET_DONE = new Set(['done', 'cancelled']);

/** A ticket is in the queue of its owning team and, if different, of the team that acts next. */
const queueEntries = (row: TicketTreeRow, open: boolean): TeamQueueEntry[] => {
  if (!open || !row.nextActor) return [];
  const teams = new Set([row.owningTeam]);
  if (row.nextActor.team) teams.add(row.nextActor.team);
  return [...teams].map((team) => ({
    team,
    ticketId: row.ticketId,
    streamId: row.streamId,
    kind: row.kind,
    title: row.title,
    status: row.status,
    priority: row.priority,
    assignee: row.assignee,
    dueAt: row.dueAt,
    nextActor: row.nextActor as NonNullable<TicketTreeRow['nextActor']>,
    buildingId: row.buildingId,
    updatedAt: row.updatedAt,
  }));
};

/** Every card some approver could decide now, once each. */
const waitingCards = (
  input: ProjectionInput,
  tickets: readonly Case[],
): { card: DecisionCard; streamId: string }[] => {
  const byId = new Map<string, { card: DecisionCard; streamId: string }>();
  for (const viewer of input.approvers) {
    for (const card of buildDecisionCards({
      tickets,
      viewer,
      data: input.data,
      now: input.now,
      config: input.config,
      jobs: input.jobs,
    })) {
      const root = tickets.find(
        (t) => t.id === card.ticketId || t.subtickets.some((s) => s.id === card.ticketId),
      );
      if (!byId.has(card.id)) byId.set(card.id, { card, streamId: root?.id ?? card.ticketId });
    }
  }
  return [...byId.values()];
};

const buildingIds = (data: ArbioDataSource): string[] => {
  const ids = new Set<string>();
  for (const unit of data.units()) {
    const b = data.buildingIdOf(unit.resourceId);
    if (b) ids.add(b);
  }
  return [...ids].sort();
};

/**
 * Projects new events into the read tables (ticket tree, team queues, waiting for approval,
 * building views, audit trail) and moves the checkpoint. Returns the notices for /stream,
 * which the caller publishes only after the read tables are up to date.
 * Runs inside the station's write lock, so projections never interleave.
 */
export const project = async (input: ProjectionInput): Promise<ProjectionResult> => {
  const { db } = input;
  let position = await getCheckpoint(db, PROJECTOR);
  const fresh: { position: number; event: DomainEvent }[] = [];
  for (;;) {
    const batch = await input.store.readAll({ afterPosition: position, limit: 1000 });
    if (batch.length === 0) break;
    for (const p of batch) fresh.push({ position: p.position, event: p.event });
    position = batch.at(-1)?.position ?? position;
  }
  if (fresh.length === 0 && !input.refresh) return { notices: [], position };

  const tickets = await input.tickets();
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const touched = new Set(fresh.map((f) => streamIdOf(f.event)));

  for (const id of touched) {
    const c = byId.get(id);
    if (!c) continue;
    const rows = [rootRow(c), ...c.subtickets.map((s) => subticketRow(c, s))];
    await upsertTicketTreeRows(db, rows);
    const caseOpen = !isTerminal(c.status);
    await replaceTeamQueueEntries(db, c.id, queueEntries(rows[0] as TicketTreeRow, caseOpen));
    for (const s of c.subtickets) {
      const row = rows.find((r) => r.ticketId === s.id) as TicketTreeRow;
      await replaceTeamQueueEntries(
        db,
        s.id,
        queueEntries(row, caseOpen && !SUBTICKET_DONE.has(s.status)),
      );
    }
  }

  const audit: AuditRow[] = fresh.map(({ position: at, event }) =>
    auditRowFromEvent(at, event, {
      buildingId: byId.get(streamIdOf(event))?.refs.buildingId ?? null,
    }),
  );
  await insertAuditRows(db, audit);

  await replaceApprovalsWaiting(db, waitingCards(input, tickets), input.now.toISOString());
  for (const buildingId of buildingIds(input.data)) {
    const view = buildBuildingView(buildingId, { data: input.data, tickets, now: input.now });
    if (view) await upsertBuildingView(db, view);
  }
  await setCheckpoint(db, PROJECTOR, position, input.now);

  return {
    notices: fresh.map(({ event }) => {
      const streamId = streamIdOf(event);
      const resource =
        streamId === STATION_STREAM_ID
          ? ('station' as const)
          : streamId === POLICY_STREAM_ID
            ? ('policy' as const)
            : ('ticket' as const);
      return {
        streamId,
        seq: event.seq,
        type: event.type,
        occurredAt: new Date(event.occurredAt).toISOString(),
        resource,
        ticketId: resource === 'ticket' ? streamId : null,
        conversationId:
          event.type === 'ConversationLinked' && 'conversationId' in event.payload
            ? String(event.payload.conversationId)
            : null,
      };
    }),
    position,
  };
};
