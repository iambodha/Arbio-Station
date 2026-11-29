import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from './client.js';
import {
  attachments,
  conversations,
  conversationTickets,
  conversationTurns,
  guestLinks,
  guestNotificationReads,
  staffEnrollment,
  ticketMeta,
} from './schema.js';

/**
 * Repositories for the v1 product tables. No domain logic; inputs are validated by the routes
 * (Zod) before they get here.
 */

// ---------------------------------------------------------------------------------------------
// Guest links
// ---------------------------------------------------------------------------------------------

export type GuestLinkRow = typeof guestLinks.$inferSelect;

export const insertGuestLink = async (db: Db, row: typeof guestLinks.$inferInsert) => {
  await db.insert(guestLinks).values(row);
};

export const listGuestLinks = (db: Db, reservationId: string): Promise<GuestLinkRow[]> =>
  db
    .select()
    .from(guestLinks)
    .where(eq(guestLinks.reservationId, reservationId))
    .orderBy(desc(guestLinks.issuedAt));

export const getGuestLink = async (db: Db, linkId: string): Promise<GuestLinkRow | null> => {
  const [row] = await db.select().from(guestLinks).where(eq(guestLinks.linkId, linkId));
  return row ?? null;
};

export const revokeGuestLink = async (db: Db, linkId: string, by: string, at: Date) => {
  await db
    .update(guestLinks)
    .set({ revokedAt: at, revokedBy: by })
    .where(and(eq(guestLinks.linkId, linkId), isNull(guestLinks.revokedAt)));
};

export const isGuestLinkRevoked = async (db: Db, linkId: string): Promise<boolean> => {
  const row = await getGuestLink(db, linkId);
  return row?.revokedAt != null;
};

// ---------------------------------------------------------------------------------------------
// Enrolment
// ---------------------------------------------------------------------------------------------

export type EnrollmentRow = typeof staffEnrollment.$inferSelect;

export const insertEnrollment = async (db: Db, row: typeof staffEnrollment.$inferInsert) => {
  await db.insert(staffEnrollment).values(row);
};

export const getEnrollment = async (db: Db, tokenHash: string): Promise<EnrollmentRow | null> => {
  const [row] = await db
    .select()
    .from(staffEnrollment)
    .where(eq(staffEnrollment.tokenHash, tokenHash));
  return row ?? null;
};

export const useEnrollment = async (db: Db, tokenHash: string, at: Date) => {
  await db
    .update(staffEnrollment)
    .set({ usedAt: at })
    .where(eq(staffEnrollment.tokenHash, tokenHash));
};

/** A new link replaces every open one of that person. */
export const expireEnrollmentsOf = async (db: Db, userId: string, at: Date) => {
  await db
    .update(staffEnrollment)
    .set({ usedAt: at })
    .where(and(eq(staffEnrollment.userId, userId), isNull(staffEnrollment.usedAt)));
};

// ---------------------------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------------------------

export type AttachmentRow = typeof attachments.$inferSelect;

export const insertAttachment = async (db: Db, row: typeof attachments.$inferInsert) => {
  await db.insert(attachments).values(row);
};

export const getAttachment = async (db: Db, id: string): Promise<AttachmentRow | null> => {
  const [row] = await db.select().from(attachments).where(eq(attachments.attachmentId, id));
  return row ?? null;
};

export const listAttachmentsOfTicket = (db: Db, ticketId: string): Promise<AttachmentRow[]> =>
  db
    .select()
    .from(attachments)
    .where(eq(attachments.ticketId, ticketId))
    .orderBy(asc(attachments.uploadedAt));

export const setAttachmentTicket = async (db: Db, ids: readonly string[], ticketId: string) => {
  if (ids.length === 0) return;
  await db
    .update(attachments)
    .set({ ticketId })
    .where(and(inArray(attachments.attachmentId, [...ids]), isNull(attachments.ticketId)));
};

// ---------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------

export type ConversationRow = typeof conversations.$inferSelect;
export type TurnRow = typeof conversationTurns.$inferSelect;

export const getConversation = async (db: Db, id: string): Promise<ConversationRow | null> => {
  const [row] = await db.select().from(conversations).where(eq(conversations.conversationId, id));
  return row ?? null;
};

export const listConversations = (
  db: Db,
  filter: { readonly status?: 'active' | 'ended'; readonly ids?: readonly string[] } = {},
): Promise<ConversationRow[]> => {
  const where = and(
    filter.status ? eq(conversations.status, filter.status) : undefined,
    filter.ids ? inArray(conversations.conversationId, [...filter.ids, '']) : undefined,
  );
  return db.select().from(conversations).where(where).orderBy(desc(conversations.startedAt));
};

export const upsertConversation = async (db: Db, row: typeof conversations.$inferInsert) => {
  await db
    .insert(conversations)
    .values(row)
    .onConflictDoUpdate({
      target: conversations.conversationId,
      set: {
        voiceSessionId: row.voiceSessionId,
        channel: row.channel,
        status: row.status,
        reservationId: row.reservationId,
        unitId: row.unitId,
        language: row.language,
        endedAt: row.endedAt,
        summary: row.summary,
        handledBy: row.handledBy,
        updatedAt: row.updatedAt,
      },
    });
};

/** Appends turns; a turn id already stored is never rewritten. Returns how many were new. */
export const appendTurns = async (
  db: Db,
  rows: readonly (typeof conversationTurns.$inferInsert)[],
): Promise<number> => {
  if (rows.length === 0) return 0;
  const inserted = await db
    .insert(conversationTurns)
    .values([...rows])
    .onConflictDoNothing({ target: [conversationTurns.conversationId, conversationTurns.turnId] })
    .returning({ seq: conversationTurns.seq });
  return inserted.length;
};

export const listTurns = (db: Db, conversationId: string): Promise<TurnRow[]> =>
  db
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.conversationId, conversationId))
    .orderBy(asc(conversationTurns.at), asc(conversationTurns.seq));

export const countTurns = async (db: Db, conversationId: string): Promise<number> =>
  (await listTurns(db, conversationId)).length;

export const linkConversationTickets = async (
  db: Db,
  conversationId: string,
  ticketIds: readonly string[],
) => {
  if (ticketIds.length === 0) return;
  await db
    .insert(conversationTickets)
    .values(ticketIds.map((ticketId) => ({ conversationId, ticketId })))
    .onConflictDoNothing();
};

export const ticketIdsOfConversations = async (
  db: Db,
  conversationIds: readonly string[],
): Promise<Map<string, string[]>> => {
  const out = new Map<string, string[]>();
  if (conversationIds.length === 0) return out;
  const rows = await db
    .select()
    .from(conversationTickets)
    .where(inArray(conversationTickets.conversationId, [...conversationIds]));
  for (const r of rows)
    out.set(r.conversationId, [...(out.get(r.conversationId) ?? []), r.ticketId]);
  return out;
};

export const conversationIdsOfTicket = async (db: Db, ticketId: string): Promise<string[]> =>
  (
    await db
      .select({ id: conversationTickets.conversationId })
      .from(conversationTickets)
      .where(eq(conversationTickets.ticketId, ticketId))
  ).map((r) => r.id);

// ---------------------------------------------------------------------------------------------
// Ticket metadata, guest notification reads
// ---------------------------------------------------------------------------------------------

export type TicketChannel = (typeof ticketMeta.$inferSelect)['channel'];

export const setTicketChannel = async (
  db: Db,
  ticketId: string,
  channel: TicketChannel,
  at: Date,
) => {
  await db.insert(ticketMeta).values({ ticketId, channel, createdAt: at }).onConflictDoNothing();
};

export const ticketChannels = async (db: Db): Promise<Map<string, TicketChannel>> =>
  new Map((await db.select().from(ticketMeta)).map((r) => [r.ticketId, r.channel]));

export const markNotificationsRead = async (
  db: Db,
  reservationId: string,
  ids: readonly string[],
  at: Date,
) => {
  if (ids.length === 0) return;
  await db
    .insert(guestNotificationReads)
    .values(ids.map((notificationId) => ({ reservationId, notificationId, readAt: at })))
    .onConflictDoNothing();
};

export const readNotificationIds = async (db: Db, reservationId: string): Promise<Set<string>> =>
  new Set(
    (
      await db
        .select({ id: guestNotificationReads.notificationId })
        .from(guestNotificationReads)
        .where(eq(guestNotificationReads.reservationId, reservationId))
    ).map((r) => r.id),
  );
