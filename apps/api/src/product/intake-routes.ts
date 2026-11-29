import { Hono } from 'hono';
import { z } from 'zod';
import type { Auth } from '../auth/better-auth.js';
import type { GuestTokens } from '../auth/guest-token.js';
import { requireStaff } from '../auth/staff.js';
import type { AppContext, AppEnv } from '../context.js';
import {
  appendTurns,
  countTurns,
  getAttachment,
  linkConversationTickets,
  upsertConversation,
} from '../db/product.js';
import { ApiError } from '../errors.js';
import type { ProductDeps } from './context.js';

const Iso = z.iso.datetime({ offset: true });
const Id = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);

const TurnSchema = z.strictObject({
  id: z.string().min(1).max(200),
  at: Iso,
  speaker: z.enum(['guest', 'station', 'staff']),
  speakerName: z.string().max(200).nullable(),
  text: z.string().max(8000),
  originalText: z.string().max(8000).nullable(),
  language: z.string().max(16).nullable(),
});

/** POST /intake/conversations body (ConversationUpsert, CONTRACTS.md §4). */
export const ConversationUpsertSchema = z.strictObject({
  schemaVersion: z.literal(1),
  conversationId: Id,
  voiceSessionId: Id,
  channel: z.enum(['voice', 'chat']),
  status: z.enum(['active', 'ended']),
  reservationId: z
    .string()
    .regex(/^rsv-[0-9a-f]{12}$/)
    .nullable(),
  unitId: z
    .string()
    .regex(/^unt-[0-9a-f]{12}$/)
    .nullable(),
  language: z.string().max(16).nullable(),
  startedAt: Iso,
  endedAt: Iso.nullable(),
  summary: z.string().max(4000).nullable(),
  turns: z.array(TurnSchema).max(2000),
  ticketIds: z.array(z.string().min(1).max(200)).max(50),
  handledBy: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ai') }),
    z.strictObject({
      kind: z.literal('staff'),
      staffId: z.string().min(1).max(200),
      name: z.string().max(200),
    }),
  ]),
});

const signedJson = (c: AppContext): unknown => {
  const raw = c.get('rawBody');
  try {
    return JSON.parse(typeof raw === 'string' ? raw : '') as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

/**
 * POST /intake/conversations (behind the HMAC guard). Idempotent per conversationId and turn
 * id: the summary and status are the latest the voice server sent; turns are only appended.
 * The conversation is linked to every ticket opened from it (the core links it at intake)
 * and to `ticketIds`, which also get a ConversationLinked event on their stream.
 */
export const conversationIntakeRoutes = (deps: ProductDeps): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  routes.post('/conversations', async (c) => {
    const body = ConversationUpsertSchema.parse(signedJson(c));
    const station = deps.holder.current();
    const now = deps.clock.now();
    // Free text is cleaned like event text (the voice server's code guard runs first).
    const clean = (t: string) => station.cleanText(t, body.reservationId);
    await upsertConversation(deps.db, {
      conversationId: body.conversationId,
      voiceSessionId: body.voiceSessionId,
      channel: body.channel,
      status: body.status,
      reservationId: body.reservationId,
      unitId: body.unitId,
      language: body.language,
      startedAt: new Date(body.startedAt),
      endedAt: body.endedAt ? new Date(body.endedAt) : null,
      summary: body.summary === null ? null : clean(body.summary),
      handledBy: body.handledBy,
      recordingBlobId: null,
      updatedAt: now,
    });
    await appendTurns(
      deps.db,
      body.turns.map((t) => ({
        conversationId: body.conversationId,
        turnId: t.id,
        at: new Date(t.at),
        speaker: t.speaker,
        speakerName: t.speakerName,
        text: clean(t.text),
        originalText: t.originalText === null ? null : clean(t.originalText),
        language: t.language,
      })),
    );
    const tickets = await station.tickets();
    const known = body.ticketIds.filter((id) => tickets.some((t) => t.id === id));
    await linkConversationTickets(deps.db, body.conversationId, known);
    for (const id of known) {
      const t = tickets.find((x) => x.id === id);
      if (t && !t.linkedConversationIds.includes(body.conversationId)) {
        await station.linkConversation(id, body.conversationId);
      }
    }
    const opened = tickets
      .filter((t) => t.linkedConversationIds.includes(body.conversationId))
      .map((t) => t.id);
    station.publishConversation(body.conversationId, [...new Set([...opened, ...known])]);
    return c.json({
      conversationId: body.conversationId,
      turnsStored: await countTurns(deps.db, body.conversationId),
    });
  });
  return routes;
};

/**
 * GET /attachments/:id: staff (2FA session), or the guest whose reservation the attachment's
 * ticket is about (or who uploaded it). Bytes with private, no-store and nosniff.
 */
export const attachmentReadRoutes = (
  deps: ProductDeps & { readonly auth: Auth; readonly guestTokens: GuestTokens },
): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  const staffGuard = requireStaff(deps.auth);
  routes.get('/:id', async (c) => {
    const id = z
      .string()
      .regex(/^att-[A-Za-z0-9_-]{6,64}$/)
      .safeParse(c.req.param('id'));
    const bearer = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(
      c.req.header('authorization') ?? '',
    )?.[1];
    let allowed = false;
    const row = id.success ? await getAttachment(deps.db, id.data) : null;
    if (bearer) {
      const claims = await deps.guestTokens.verify(bearer);
      if (row) {
        const own = row.uploaderType === 'guest' && row.uploaderId === claims.reservationId;
        const ticket = row.ticketId
          ? (await deps.holder.current().tickets()).find((t) => t.id === row.ticketId)
          : undefined;
        const theirs = ticket?.refs.reservationIds.includes(claims.reservationId) ?? false;
        allowed = own || theirs;
      }
    } else {
      await staffGuard(c, async () => {});
      allowed = row !== null;
    }
    // Same answer for "does not exist" and "not yours".
    const bytes = allowed && row ? await deps.blobs.get(row.attachmentId) : null;
    if (!row || !bytes) throw new ApiError(404, 'NOT_FOUND', 'No such attachment');
    return new Response(bytes, {
      headers: {
        'content-type': row.contentType,
        'content-length': String(bytes.byteLength),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        'content-disposition': row.kind === 'photo' ? 'inline' : 'attachment',
      },
    });
  });
  return routes;
};
