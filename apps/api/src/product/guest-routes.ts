import { ticketNumbers } from './numbers.js';
import { randomUUID } from 'node:crypto';
import type { GuestTickets } from '@arbio-station/api-client/contracts';
import {
  CategorySchema,
  HourMinuteSchema,
  IntentKindSchema,
  LocalDateSchema,
  RequestItemSchema,
  type RequestLanguage,
  requestLanguageFor,
  TEMPLATES,
} from '@arbio-station/tickets';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AppContext, type AppEnv, guestActorOf } from '../context.js';
import {
  type AttachmentRow,
  insertAttachment,
  listAttachmentsOfTicket,
  markNotificationsRead,
  readNotificationIds,
  setTicketChannel,
} from '../db/product.js';
import { ApiError } from '../errors.js';
import { unwrap } from '../station/routes.js';
import { namesFrom, type ProductDeps } from './context.js';
import {
  guestRequestsOf,
  guestTicketOf,
  guestTicketsOf,
  guestTimelineOf,
  isRequestKind,
  requestNotificationsOf,
} from './guest-view.js';
import { assertOwnUploads } from './staff-routes.js';
import { guestAccessOf, guestGuideOf, guestStayOf } from './stay.js';
import { attachmentOf } from './tickets.js';
import { readUpload } from './uploads.js';

const readJson = async (c: AppContext): Promise<unknown> => {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

/** What the guest app may send: the reservation always comes from the token, never the body. */
const GuestIntentBodySchema = z.strictObject({
  /** Client idempotency key; namespaced by reservation on the server. */
  intentId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  kind: IntentKindSchema,
  ticketId: z.string().min(1).max(200).optional(),
  details: z
    .strictObject({
      requestedTime: HourMinuteSchema.optional(),
      requestedDate: LocalDateSchema.optional(),
      nights: z.number().int().positive().max(30).optional(),
      untilDate: LocalDateSchema.optional(),
      item: RequestItemSchema.optional(),
      text: z.string().max(1000).optional(),
    })
    .optional(),
});

const LangSchema = z.enum(['en', 'de', 'it', 'fr']).optional().catch(undefined);

const ReportBodySchema = z.strictObject({
  intentId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  category: CategorySchema,
  description: z.string().trim().min(1).max(4000),
  selfHelpTried: z.string().trim().max(500).optional(),
  attachmentIds: z.array(z.string().max(100)).max(10).optional(),
});

const ReadBodySchema = z.strictObject({ ids: z.array(z.string().max(300)).max(200) });

/**
 * Guest routes (behind requireGuest: a token for exactly one reservation). Every read is
 * filtered by the token's reservation; the guest sees templates and their own data only.
 */
export const productGuestRoutes = (deps: ProductDeps): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  const station = () => deps.holder.current();

  /** Request texts: the app's language (?lang=), else the guest's booking language. */
  const langOf = (c: AppContext, reservationId: string): RequestLanguage =>
    LangSchema.parse(c.req.query('lang')) ??
    requestLanguageFor(station().data.reservation(reservationId)?.guest.preferredLanguage);

  const requestsOf = async (reservationId: string, lang: RequestLanguage) => {
    const s = station();
    return guestRequestsOf(await s.stationEvents(), await s.tickets(), reservationId, lang);
  };

  const ticketsOf = async (reservationId: string): Promise<GuestTickets> => {
    const s = station();
    const status = await s.guestStatus(reservationId);
    return {
      reservationId,
      tickets: guestTicketsOf(await s.tickets(), reservationId, s.data),
      backupCodeReady: status.backupCodeReady,
    };
  };

  routes.get('/status', async (c) => {
    const guest = guestActorOf(c);
    return c.json(await station().guestStatus(guest.reservationId));
  });

  routes.get('/stay', async (c) => {
    const guest = guestActorOf(c);
    const s = station();
    // Approved stay changes show right away (oldest first, so the latest wins).
    const changes = (await s.tickets())
      .flatMap((t) => t.reservationChanges)
      .filter((x) => x.reservationId === guest.reservationId);
    const stay = guestStayOf(s.data, guest.reservationId, deps.clock.now(), changes);
    if (!stay) throw new ApiError(404, 'NOT_FOUND', 'Stay not found');
    return c.json(stay);
  });

  routes.get('/access', (c) => {
    const guest = guestActorOf(c);
    return c.json(guestAccessOf(station().data, guest.reservationId, deps.clock.now()));
  });

  routes.get('/guide', (c) => {
    const guest = guestActorOf(c);
    return c.json(guestGuideOf(station().data, guest.reservationId));
  });

  routes.get('/tickets', async (c) => c.json(await ticketsOf(guestActorOf(c).reservationId)));

  routes.get('/tickets/:id', async (c) => {
    const guest = guestActorOf(c);
    const id = z.string().min(1).max(200).parse(c.req.param('id'));
    const s = station();
    const tickets = await s.tickets();
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const ticket = byId.get(id);
    const view = ticket ? guestTicketOf(ticket, guest.reservationId, s.data, byId, ticketNumbers(tickets)) : null;
    if (!ticket || !view) throw new ApiError(404, 'NOT_FOUND', 'No such ticket');
    const incident = ticket.parentId ? (byId.get(ticket.parentId) ?? null) : null;
    const { history } = guestTimelineOf(
      await s.history(ticket.id),
      guest.reservationId,
      s.data,
      incident,
    );
    const names = await namesFrom(deps.db, s.data);
    // The guest sees the files they sent themselves, never staff uploads.
    const files = (await listAttachmentsOfTicket(deps.db, ticket.id))
      .filter((a) => a.uploaderType === 'guest' && a.uploaderId === guest.reservationId)
      .map((a) => attachmentOf(a, names));
    return c.json({ ...view, history, attachments: files });
  });

  routes.post('/attachments', async (c) => {
    const guest = guestActorOf(c);
    const upload = await readUpload(c, 'guest');
    const attachmentId = `att-${randomUUID().replaceAll('-', '')}`;
    await deps.blobs.put(attachmentId, upload.bytes);
    const row: AttachmentRow = {
      attachmentId,
      ticketId: null,
      reservationId: guest.reservationId,
      uploaderType: 'guest',
      uploaderId: guest.reservationId,
      kind: upload.kind,
      contentType: upload.contentType,
      sizeBytes: upload.bytes.byteLength,
      fileName: upload.fileName,
      uploadedAt: deps.clock.now(),
    };
    await insertAttachment(deps.db, row);
    return c.json(attachmentOf(row, await namesFrom(deps.db, station().data)), 201);
  });

  /** Staff read the guest's own words as the title ("The shower is broken"), not "Guest report: appliance". */
  const reportTitle = (description: string, topic: string): string => {
    const first = description.trim().split(/(?<=[.!?])\s+|\n/)[0]?.trim().replace(/[.!?]+$/, '') ?? '';
    if (first.length < 4) return `${topic.charAt(0).toUpperCase()}${topic.slice(1)}`.slice(0, 140);
    const capped = first.length > 90 ? `${first.slice(0, 87).trimEnd()}…` : first;
    return `${capped.charAt(0).toUpperCase()}${capped.slice(1)}`;
  };

  routes.post('/reports', async (c) => {
    const guest = guestActorOf(c);
    const body = ReportBodySchema.parse(await readJson(c));
    const ids = body.attachmentIds ?? [];
    await assertOwnUploads(deps, ids, { type: 'guest', id: guest.reservationId });
    const s = station();
    const reservation = s.data.reservation(guest.reservationId);
    if (!reservation) throw new ApiError(404, 'NOT_FOUND', 'Stay not found');
    const topic = TEMPLATES.en.topic[body.category];
    const result = unwrap(
      await s.guestReport(
        guest,
        {
          schemaVersion: 1,
          extractionId: `app:${guest.reservationId}:${body.intentId}`,
          conversationId: `app-report:${body.intentId}`,
          reservationId: guest.reservationId,
          reportedAt: deps.clock.now().toISOString(),
          language: reservation.guest.preferredLanguage.slice(0, 8),
          category: body.category,
          title: reportTitle(body.description, topic),
          summary: body.description,
          suggestedPriority: 'medium',
          selfHelpTried: body.selfHelpTried ? [body.selfHelpTried] : [],
          confidence: 1,
          guestConfirmed: true,
        },
        ids,
      ),
    );
    if (!result.ticketId) throw new ApiError(422, 'UNPROCESSABLE', 'The report was not accepted');
    if (!result.duplicate) {
      await setTicketChannel(deps.db, result.ticketId, 'guest_app', deps.clock.now());
    }
    return c.json(
      { ticketId: result.ticketId, duplicate: result.duplicate },
      result.duplicate ? 200 : 202,
    );
  });

  routes.post('/intents', async (c) => {
    const guest = guestActorOf(c);
    const body = GuestIntentBodySchema.parse(await readJson(c));
    const s = station();
    // Free text only travels with an "other" item (as a redacted staff note); never otherwise.
    const { text, ...rest } = body.details ?? {};
    const keepText =
      !isRequestKind(body.kind) ||
      (body.kind === 'guest_requests_item' && body.details?.item === 'other');
    const details = keepText && text !== undefined ? { ...rest, text } : rest;
    const result = unwrap(
      await s.guestIntent(guest, {
        schemaVersion: 1,
        intentId: `guest-app:${guest.reservationId}:${body.intentId}`,
        kind: body.kind,
        channel: 'chat',
        botId: 'guest-app',
        reservationId: guest.reservationId,
        ...(body.ticketId ? { ticketId: body.ticketId } : {}),
        occurredAt: s.clock.now().toISOString(),
        details,
        confidence: 1,
      }),
    );
    const requestId = `guest-app:${guest.reservationId}:${body.intentId}`;
    const request = isRequestKind(body.kind)
      ? ((await requestsOf(guest.reservationId, langOf(c, guest.reservationId))).find(
          (r) => r.requestId === requestId,
        ) ?? null)
      : null;
    return c.json(
      { accepted: true, duplicate: result.duplicate, ticketId: result.ticketId, request },
      result.duplicate ? 200 : 202,
    );
  });

  routes.get('/requests', async (c) => {
    const guest = guestActorOf(c);
    return c.json({
      requests: await requestsOf(guest.reservationId, langOf(c, guest.reservationId)),
    });
  });

  routes.get('/notifications', async (c) => {
    const guest = guestActorOf(c);
    const s = station();
    const tickets = await s.tickets();
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const read = await readNotificationIds(deps.db, guest.reservationId);
    const notifications = [];
    for (const t of tickets) {
      if (!t.guestNotices.some((n) => n.reservationId === guest.reservationId)) continue;
      const incident = t.parentId ? (byId.get(t.parentId) ?? null) : null;
      const { notices } = guestTimelineOf(
        await s.history(t.id),
        guest.reservationId,
        s.data,
        incident,
      );
      for (const n of notices) notifications.push({ ...n, read: read.has(n.id) });
    }
    const requests = await requestsOf(guest.reservationId, langOf(c, guest.reservationId));
    for (const n of requestNotificationsOf(requests)) {
      notifications.push({ ...n, read: read.has(n.id) });
    }
    notifications.sort((a, b) => b.at.localeCompare(a.at));
    return c.json({ notifications });
  });

  routes.post('/notifications/read', async (c) => {
    const guest = guestActorOf(c);
    const body = ReadBodySchema.parse(await readJson(c));
    await markNotificationsRead(deps.db, guest.reservationId, body.ids, deps.clock.now());
    return c.json({ ok: true });
  });

  // Phase 4: the backup code a person approved, for the verified guest of this reservation.
  routes.post('/backup-code', async (c) => {
    const guest = guestActorOf(c);
    const result = unwrap(await station().releaseBackupCode(guest));
    if (!result.released) {
      throw new ApiError(403, 'POLICY_DENIED', `${result.denied.rule}: ${result.denied.reason}`);
    }
    return c.json({ codes: result.codes });
  });

  return routes;
};
