import { ticketNumbers } from './numbers.js';
import type { ConversationSummary, TranscriptTurn } from '@arbio-station/api-client/contracts';
import type { Case, Clock, PmsAdapter, StaffActor, TeamId } from '@arbio-station/tickets';
import { isNotNull } from 'drizzle-orm';
import type { BlobStore } from '../blobs/blob-store.js';
import type { Db } from '../db/client.js';
import {
  type ConversationRow,
  listConversations,
  type TurnRow,
  ticketChannels,
  ticketIdsOfConversations,
} from '../db/product.js';
import { user } from '../db/schema.js';
import type { Env } from '../env.js';
import type { Logger } from '../logging/logger.js';
import type { StationHolder } from '../station/holder.js';
import type { RowContext } from './tickets.js';
import type { ActorNames } from './timeline.js';

/** Everything the product routes need (injected; tests use in-memory doubles). */
export interface ProductDeps {
  readonly env: Env;
  readonly db: Db;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly holder: StationHolder;
  readonly blobs: BlobStore;
}

export const TEAM_NAMES: Readonly<Record<TeamId, string>> = {
  guest_comm_de_at: 'Guest Communication',
  property_management_de: 'Property Management Berlin',
  property_management_at: 'Property Management Vienna',
  guest_experience: 'Guest Experience',
  central_ops: 'Central Ops',
  finops: 'FinOps',
};

export interface StaffRecord {
  readonly staffId: string;
  readonly name: string;
  readonly email: string;
  readonly team: string | null;
  readonly role: string;
  readonly senior: boolean;
}

export const staffRecords = async (db: Db): Promise<StaffRecord[]> =>
  (
    await db
      .select({
        staffId: user.staffId,
        name: user.name,
        email: user.email,
        team: user.team,
        role: user.role,
        senior: user.senior,
      })
      .from(user)
      .where(isNotNull(user.staffId))
  ).flatMap((r) => (r.staffId ? [{ ...r, staffId: r.staffId }] : []));

export const namesFrom = async (db: Db, data: PmsAdapter): Promise<ActorNames> => {
  const staff = new Map((await staffRecords(db)).map((s) => [s.staffId, s.name]));
  return {
    staff: (id) => staff.get(id) ?? null,
    guest: (id) => data.reservation(id)?.guest.firstName ?? null,
  };
};

/** The row context for the caller (names, channels, their pending decisions per ticket). */
export const rowContext = async (deps: ProductDeps, me: StaffActor): Promise<RowContext> => {
  const station = deps.holder.current();
  const cards = await station.inbox(me);
  const tickets = await station.tickets();
  const pending = new Map<string, number>();
  for (const card of cards) {
    const root =
      tickets.find(
        (t) => t.id === card.ticketId || t.subtickets.some((s) => s.id === card.ticketId),
      )?.id ?? card.ticketId;
    pending.set(root, (pending.get(root) ?? 0) + 1);
  }
  return {
    data: station.data,
    now: deps.clock.now(),
    names: await namesFrom(deps.db, station.data),
    channels: await ticketChannels(deps.db),
    pendingByTicket: pending,
    numbers: ticketNumbers(tickets),
  };
};

/** Tickets a conversation belongs to: opened from it (core) or linked (table). */
export const ticketIdsFor = (
  conversationId: string,
  tickets: readonly Case[],
  linked: ReadonlyMap<string, readonly string[]>,
): string[] => [
  ...new Set([
    ...tickets.filter((t) => t.linkedConversationIds.includes(conversationId)).map((t) => t.id),
    ...(linked.get(conversationId) ?? []),
  ]),
];

export const conversationSummaryOf = (
  row: ConversationRow,
  ticketIds: readonly string[],
  data: PmsAdapter,
): ConversationSummary => {
  const handledBy = row.handledBy as ConversationSummary['handledBy'];
  return {
    conversationId: row.conversationId,
    channel: row.channel,
    status: row.status,
    reservationId: row.reservationId,
    unitId: row.unitId,
    guestName: row.reservationId
      ? (data.reservation(row.reservationId)?.guest.firstName ?? null)
      : null,
    language: row.language,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    summary: row.summary,
    ticketIds,
    handledBy: handledBy?.kind === 'staff' ? handledBy : { kind: 'ai' },
  };
};

export const turnOf = (t: TurnRow): TranscriptTurn => ({
  id: t.turnId,
  at: t.at.toISOString(),
  speaker: t.speaker,
  speakerName: t.speakerName,
  text: t.text,
  originalText: t.originalText,
  language: t.language,
});

/** Conversations of a ticket (opened from it or linked), newest first. */
export const conversationsOfTicket = async (
  deps: ProductDeps,
  ticket: Case,
  tickets: readonly Case[],
): Promise<ConversationSummary[]> => {
  const all = await listConversations(deps.db);
  const linked = await ticketIdsOfConversations(
    deps.db,
    all.map((c) => c.conversationId),
  );
  return all
    .map((row) => ({ row, ids: ticketIdsFor(row.conversationId, tickets, linked) }))
    .filter(({ ids }) => ids.includes(ticket.id))
    .map(({ row, ids }) => conversationSummaryOf(row, ids, deps.holder.current().data));
};
