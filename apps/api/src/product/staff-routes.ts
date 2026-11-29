import { randomUUID } from 'node:crypto';
import type {
  GuestLinkInfo,
  JoinGrant,
  ReservationSummary,
  StaffDirectory,
  StaffMember,
} from '@arbio-station/api-client/contracts';
import {
  type CommandInput,
  GUEST_OWNER_TEAM,
  ReservationIdSchema,
  type StaffRole,
  TeamIdSchema,
} from '@arbio-station/tickets';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { z } from 'zod';
import type { GuestTokens } from '../auth/guest-token.js';
import { type AppContext, type AppEnv, staffActorOf } from '../context.js';
import {
  type AttachmentRow,
  getAttachment,
  getConversation,
  getGuestLink,
  insertAttachment,
  insertGuestLink,
  linkConversationTickets,
  listAttachmentsOfTicket,
  listConversations,
  listGuestLinks,
  listTurns,
  revokeGuestLink,
  setTicketChannel,
  ticketIdsOfConversations,
} from '../db/product.js';
import { ApiError } from '../errors.js';
import { apiErrorOf, assertAllowed } from '../station/errors.js';
import { unwrap } from '../station/routes.js';
import {
  conversationSummaryOf,
  conversationsOfTicket,
  namesFrom,
  type ProductDeps,
  rowContext,
  staffRecords,
  TEAM_NAMES,
  ticketIdsFor,
  turnOf,
} from './context.js';
import { agentActivity, agentSummary } from './agent-feed.js';
import { reservationSummaryOf } from './stay.js';
import { attachmentOf, listTickets, parseTicketQuery, ticketDetailOf } from './tickets.js';
import { readUpload } from './uploads.js';

const IdSchema = z.string().min(1).max(200);

const jsonBody = async (c: AppContext): Promise<unknown> => {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

const CreateTicketBodySchema = z.strictObject({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().min(1).max(4000),
  category: z.string(),
  priority: z.string().optional(),
  reservationId: z.string().optional(),
  unitId: z.string().optional(),
  buildingId: z.string().optional(),
  owningTeam: z.string().optional(),
  attachmentIds: z.array(z.string().max(100)).max(20).optional(),
});
const NoteBodySchema = z.strictObject({ text: z.string().trim().min(1).max(4000) });
const StatusBodySchema = z.strictObject({
  to: z.string(),
  reason: z.string().trim().min(1).max(1000),
});
const LinkBodySchema = z.strictObject({ conversationId: IdSchema });
const GuestLinkBodySchema = z.strictObject({ reservationId: ReservationIdSchema });

const ReservationQuerySchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  unitId: z.string().max(100).optional(),
  activeOn: z.iso.date().optional(),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const ConversationQuerySchema = z.strictObject({
  active: z.enum(['true', 'false']).optional(),
  ticketId: IdSchema.optional(),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const offsetOf = (cursor: string | undefined): number => {
  const m = cursor ? /^o:(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString()) : null;
  return m?.[1] ? Number(m[1]) : 0;
};
const page = <T>(items: readonly T[], cursor: string | undefined, limit = 50) => {
  const offset = offsetOf(cursor);
  return {
    data: items.slice(offset, offset + limit),
    meta: {
      nextCursor:
        offset + limit < items.length
          ? Buffer.from(`o:${offset + limit}`).toString('base64url')
          : null,
      total: items.length,
    },
  };
};

/** Join grants live at most 10 minutes (CONTRACTS.md §3). */
export const JOIN_GRANT_TTL_S = 10 * 60;
export const JOIN_GRANT_AUDIENCE = 'voice-operator';

const linkInfoOf = (row: Awaited<ReturnType<typeof listGuestLinks>>[number]): GuestLinkInfo => ({
  linkId: row.linkId,
  reservationId: row.reservationId,
  issuedBy: row.issuedBy,
  issuedAt: row.issuedAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
});

/**
 * The v1 staff surface (CONTRACTS.md §1–§3), mounted behind requireStaff.
 */
export const productStaffRoutes = (
  deps: ProductDeps & { readonly guestTokens: GuestTokens },
): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  const station = () => deps.holder.current();

  // ------------------------------------------------------------------ directory, reservations

  routes.get('/staff/directory', async (c) => {
    const staff: StaffMember[] = (await staffRecords(deps.db)).flatMap((s) => {
      const team = TeamIdSchema.safeParse(s.team);
      if (!team.success) return [];
      const roles: StaffRole[] = [];
      if (s.role === 'lead') roles.push('lead');
      if (s.senior) roles.push('senior');
      return [{ staffId: s.staffId, name: s.name, email: s.email, team: team.data, roles }];
    });
    const body: StaffDirectory = {
      staff: staff.sort((a, b) => a.name.localeCompare(b.name)),
      teams: TeamIdSchema.options.map((teamId) => ({ teamId, name: TEAM_NAMES[teamId] })),
    };
    return c.json(body);
  });

  routes.get('/reservations', async (c) => {
    const query = ReservationQuerySchema.parse(c.req.query());
    const data = station().data;
    const now = deps.clock.now();
    const q = query.q?.toLowerCase();
    const all: ReservationSummary[] = data
      .units()
      .flatMap((u) => data.reservationsForUnit(u.resourceId))
      .filter((r) => !query.unitId || r.unitResourceId === query.unitId)
      .filter(
        (r) =>
          !query.activeOn || (r.arrivalDate <= query.activeOn && query.activeOn < r.departureDate),
      )
      .map((r) => reservationSummaryOf(data, r, now))
      .filter(
        (r) =>
          !q ||
          [r.guestName, r.bookingRef ?? '', r.reservationId, r.unitName]
            .join('\n')
            .toLowerCase()
            .includes(q),
      )
      .sort((a, b) => b.checkIn.localeCompare(a.checkIn));
    return c.json(page(all, query.cursor, query.limit));
  });

  // ------------------------------------------------------------------ guest links

  routes.post('/guest-links', async (c) => {
    const actor = staffActorOf(c);
    if (actor.team !== GUEST_OWNER_TEAM && !actor.roles.includes('lead')) {
      throw new ApiError(403, 'FORBIDDEN', 'Only Guest Communication or a lead issues guest links');
    }
    const body = GuestLinkBodySchema.parse(await jsonBody(c));
    const issued = await deps.guestTokens.issue(body.reservationId);
    await insertGuestLink(deps.db, {
      linkId: issued.jti,
      reservationId: issued.reservationId,
      issuedBy: actor.staffId,
      issuedAt: deps.clock.now(),
      expiresAt: issued.expiresAt,
      revokedAt: null,
      revokedBy: null,
    });
    await station().recordGuestLink(actor, {
      reservationId: issued.reservationId,
      linkId: issued.jti,
      expiresAt: issued.expiresAt,
    });
    deps.logger.info('guest link issued', {
      reservationId: issued.reservationId,
      issuedBy: actor.staffId,
      linkId: issued.jti,
    });
    // The token sits in the fragment: it never reaches server logs or referrers.
    return c.json(
      {
        token: issued.token,
        url: `${deps.env.publicBaseUrl}/s/${issued.reservationId}#t=${issued.token}`,
        expiresAt: issued.expiresAt.toISOString(),
      },
      201,
    );
  });

  routes.get('/guest-links', async (c) => {
    const reservationId = ReservationIdSchema.parse(c.req.query('reservationId'));
    return c.json({ links: (await listGuestLinks(deps.db, reservationId)).map(linkInfoOf) });
  });

  routes.post('/guest-links/:linkId/revoke', async (c) => {
    const actor = staffActorOf(c);
    if (actor.team !== GUEST_OWNER_TEAM && !actor.roles.includes('lead')) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Only Guest Communication or a lead revokes guest links',
      );
    }
    const linkId = IdSchema.parse(c.req.param('linkId'));
    const link = await getGuestLink(deps.db, linkId);
    if (!link) throw new ApiError(404, 'NOT_FOUND', 'No such guest link');
    if (!link.revokedAt) {
      await revokeGuestLink(deps.db, linkId, actor.staffId, deps.clock.now());
      await station().recordGuestLinkRevoked(actor, { reservationId: link.reservationId, linkId });
      deps.logger.info('guest link revoked', { linkId, revokedBy: actor.staffId });
    }
    const after = await getGuestLink(deps.db, linkId);
    if (!after) throw new ApiError(404, 'NOT_FOUND', 'No such guest link');
    return c.json(linkInfoOf(after));
  });

  // ------------------------------------------------------------------ tickets

  routes.get('/tickets', async (c) => {
    const me = staffActorOf(c);
    const query = parseTicketQuery(c.req.queries());
    const ctx = await rowContext(deps, me);
    return c.json(listTickets(await station().tickets(), query, me, ctx));
  });

  routes.post('/tickets', async (c) => {
    const me = staffActorOf(c);
    const body = CreateTicketBodySchema.parse(await jsonBody(c));
    const { attachmentIds = [], ...ticket } = body;
    await assertOwnUploads(deps, attachmentIds, { type: 'staff', id: me.staffId });
    const r = await station().openStaffTicket(me, ticket, attachmentIds);
    const opened = unwrap(r);
    if (!opened.duplicate)
      await setTicketChannel(deps.db, opened.ticketId, 'staff', deps.clock.now());
    return c.json({ ticketId: opened.ticketId }, opened.duplicate ? 200 : 201);
  });

  // Station as a visible teammate (docs/product/AGENTIC_UX.md).
  const feed = async (me: ReturnType<typeof staffActorOf>) => {
    const s = station();
    const tickets = await s.tickets();
    const histories = new Map(
      await Promise.all(tickets.map(async (t) => [t.id, await s.history(t.id)] as const)),
    );
    const learning = await s.learningState();
    const ctx = await rowContext(deps, me);
    const items = agentActivity({ tickets, histories, learning, config: await s.config(), ctx });
    return { items, learning, ctx, waiting: [...ctx.pendingByTicket.values()].reduce((a, b) => a + b, 0) };
  };
  routes.get('/agent/summary', async (c) => {
    const { items, learning, ctx, waiting } = await feed(staffActorOf(c));
    return c.json(agentSummary(items, waiting, learning, ctx.now));
  });
  routes.get('/agent/activity', async (c) => {
    const limit = z.coerce.number().int().min(1).max(200).default(30).parse(c.req.query('limit'));
    const { items } = await feed(staffActorOf(c));
    return c.json({ items: items.slice(0, limit) });
  });

  routes.get('/tickets/:id/detail', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const tickets = await station().tickets();
    const ticket = tickets.find((t) => t.id === id);
    if (!ticket) throw new ApiError(404, 'NOT_FOUND', `No ticket ${id}`);
    const ctx = await rowContext(deps, me);
    const names = ctx.names;
    return c.json(
      ticketDetailOf({
        ticket,
        events: await station().history(ticket.id),
        me,
        ctx,
        cards: await station().cardsOfTicket(me, ticket.id),
        conversations: await conversationsOfTicket(deps, ticket, tickets),
        attachments: (await listAttachmentsOfTicket(deps.db, ticket.id)).map((a) =>
          attachmentOf(a, names),
        ),
      }),
    );
  });

  /** One core command on a ticket; denials → 403, invalid transitions → 409. */
  const runCommand = async (
    c: AppContext,
    ticketId: string,
    build: (caseId: string) => CommandInput,
  ) => {
    const r = await station().ticketCommand(ticketId, build);
    if (!r.ok) {
      const e = r.error;
      if (e.code === 'CLOSE_GUARD_FAILED') {
        const blockers = Array.isArray(e.details?.blockers) ? (e.details.blockers as string[]) : [];
        throw new ApiError(
          409,
          'INVALID_TRANSITION',
          'The ticket cannot close yet',
          {},
          blockers.map((b) => ({ path: 'closeBlockers', message: b })),
        );
      }
      if (
        e.code === 'INVALID_TRANSITION' ||
        e.code === 'NOTHING_TO_REOPEN' ||
        e.code === 'CASE_IS_TERMINAL' ||
        e.code === 'GUEST_CONFIRMATION_REQUIRED'
      ) {
        throw new ApiError(409, 'INVALID_TRANSITION', `${e.code}: ${e.message}`);
      }
      throw apiErrorOf(e);
    }
    assertAllowed(r.value);
    const t = (await station().tickets()).find((x) => x.id === ticketId);
    return c.json({
      ticketId,
      nextActor: t?.nextActor ?? null,
      events: r.value.map((e) => e.type),
    });
  };

  routes.post('/tickets/:id/notes', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const body = NoteBodySchema.parse(await jsonBody(c));
    return runCommand(c, id, (caseId) => ({
      type: 'AddInternalNote',
      caseId,
      actor: me,
      text: body.text,
    }));
  });

  routes.post('/tickets/:id/status', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const body = StatusBodySchema.parse(await jsonBody(c));
    const to = body.to;
    const current = (await station().tickets()).find((t) => t.id === id);
    if (!current) throw new ApiError(404, 'NOT_FOUND', `No ticket ${id}`);
    return runCommand(c, id, (caseId): CommandInput => {
      if (to === 'cancelled') return { type: 'Cancel', caseId, actor: me, reason: body.reason };
      if (to === 'resolved_pending_guest_notice') {
        return { type: 'ConfirmFix', caseId, actor: me, note: body.reason };
      }
      if (
        to === 'in_progress' &&
        ['closed', 'resolved_pending_guest_notice', 'fix_reported'].includes(current.status)
      ) {
        return { type: 'Reopen', caseId, actor: me, reason: body.reason };
      }
      return { type: 'ChangeStatus', caseId, actor: me, to: to as never, reason: body.reason };
    });
  });

  routes.post('/tickets/:id/conversations', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const body = LinkBodySchema.parse(await jsonBody(c));
    const conv = await getConversation(deps.db, body.conversationId);
    if (!conv) throw new ApiError(404, 'NOT_FOUND', 'No such conversation');
    const res = await runCommand(c, id, (caseId) => ({
      type: 'LinkConversation',
      caseId,
      actor: me,
      conversationId: body.conversationId,
    }));
    await linkConversationTickets(deps.db, body.conversationId, [id]);
    station().publishConversation(body.conversationId, [id]);
    return res;
  });

  routes.post('/tickets/:id/attachments', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const ticket = (await station().tickets()).find((t) => t.id === id);
    if (!ticket) throw new ApiError(404, 'NOT_FOUND', `No ticket ${id}`);
    const upload = await readUpload(c, 'staff');
    const attachmentId = `att-${randomUUID().replaceAll('-', '')}`;
    await deps.blobs.put(attachmentId, upload.bytes);
    const row: AttachmentRow = {
      attachmentId,
      ticketId: id,
      reservationId: null,
      uploaderType: 'staff',
      uploaderId: me.staffId,
      kind: upload.kind,
      contentType: upload.contentType,
      sizeBytes: upload.bytes.byteLength,
      fileName: upload.fileName,
      uploadedAt: deps.clock.now(),
    };
    await insertAttachment(deps.db, row);
    unwrap(
      await station().addAttachments(id, me, [
        { attachmentId, kind: row.kind, contentType: row.contentType, sizeBytes: row.sizeBytes },
      ]),
    );
    return c.json(attachmentOf(row, await namesFrom(deps.db, station().data)), 201);
  });

  // ------------------------------------------------------------------ conversations

  routes.get('/conversations', async (c) => {
    const query = ConversationQuerySchema.parse(c.req.query());
    const rows = await listConversations(
      deps.db,
      query.active === 'true'
        ? { status: 'active' }
        : query.active === 'false'
          ? { status: 'ended' }
          : {},
    );
    const tickets = await station().tickets();
    const linked = await ticketIdsOfConversations(
      deps.db,
      rows.map((r) => r.conversationId),
    );
    const items = rows
      .map((row) =>
        conversationSummaryOf(
          row,
          ticketIdsFor(row.conversationId, tickets, linked),
          station().data,
        ),
      )
      .filter((s) => !query.ticketId || s.ticketIds.includes(query.ticketId));
    return c.json(page(items, query.cursor, query.limit));
  });

  routes.get('/conversations/:id', async (c) => {
    const id = IdSchema.parse(c.req.param('id'));
    const row = await getConversation(deps.db, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'No such conversation');
    const tickets = await station().tickets();
    const linked = await ticketIdsOfConversations(deps.db, [id]);
    const recording = row.recordingBlobId ? await deps.blobs.get(row.recordingBlobId) : null;
    return c.json({
      ...conversationSummaryOf(row, ticketIdsFor(id, tickets, linked), station().data),
      turns: (await listTurns(deps.db, id)).map(turnOf),
      recordingUrl: recording ? `/conversations/${id}/recording` : null,
    });
  });

  routes.get('/conversations/:id/recording', async (c) => {
    const id = IdSchema.parse(c.req.param('id'));
    const row = await getConversation(deps.db, id);
    const bytes = row?.recordingBlobId ? await deps.blobs.get(row.recordingBlobId) : null;
    if (!bytes) throw new ApiError(404, 'NOT_FOUND', 'No recording for this conversation');
    return new Response(bytes, {
      headers: {
        'content-type': 'audio/wav',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  routes.post('/conversations/:id/join', async (c) => {
    const me = staffActorOf(c);
    const id = IdSchema.parse(c.req.param('id'));
    const row = await getConversation(deps.db, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'No such conversation');
    if (row.status !== 'active') throw new ApiError(409, 'CONFLICT', 'This conversation has ended');
    if (!deps.env.voiceGrantSecret) {
      throw new ApiError(
        503,
        'UPSTREAM_UNAVAILABLE',
        'Live takeover is not configured (VOICE_GRANT_SECRET)',
      );
    }
    const name =
      (await staffRecords(deps.db)).find((s) => s.staffId === me.staffId)?.name ?? me.staffId;
    const now = Math.floor(deps.clock.now().getTime() / 1000);
    const exp = now + JOIN_GRANT_TTL_S;
    const grant = await new SignJWT({ name, sid: row.voiceSessionId, cid: id })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(me.staffId)
      .setAudience(JOIN_GRANT_AUDIENCE)
      .setIssuer('arbio-station')
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .setJti(randomUUID())
      .sign(new TextEncoder().encode(deps.env.voiceGrantSecret));
    deps.logger.info('voice join grant issued', { conversationId: id, staffId: me.staffId });
    const body: JoinGrant = {
      conversationId: id,
      voiceSessionId: row.voiceSessionId,
      grant,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
    return c.json(body);
  });

  return routes;
};

/** Attachment ids sent with a ticket or report must be the caller's own, not yet used uploads. */
export const assertOwnUploads = async (
  deps: Pick<ProductDeps, 'db'>,
  ids: readonly string[],
  owner: { readonly type: 'staff' | 'guest'; readonly id: string },
): Promise<void> => {
  for (const id of ids) {
    const row = await getAttachment(deps.db, id);
    if (!row || row.uploaderType !== owner.type || row.uploaderId !== owner.id || row.ticketId) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `attachmentIds: ${id} is not an unused upload of yours`,
      );
    }
  }
};
