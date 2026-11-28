import { HourMinuteSchema, IntentKindSchema, LocalDateSchema } from '@arbio-station/tickets';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, guestActorOf } from '../context.js';
import { ApiError } from '../errors.js';
import type { StationHolder } from './holder.js';
import { unwrap } from './routes.js';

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
      text: z.string().max(1000).optional(),
    })
    .optional(),
});

/**
 * Guest routes (mounted behind requireGuest: a token for exactly one reservation).
 * Every query is filtered by the token's reservation; a guest reads only their guest views
 * (templates, no free text) and sends intents, never actions.
 * - GET /guest/status
 * - POST /guest/intents
 */
export const guestRoutes = (holder: StationHolder): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();

  routes.get('/status', async (c) => {
    const guest = guestActorOf(c);
    return c.json(await holder.current().guestStatus(guest.reservationId));
  });

  routes.post('/intents', async (c) => {
    const guest = guestActorOf(c);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
    }
    const body = GuestIntentBodySchema.parse(raw);
    const station = holder.current();
    const result = unwrap(
      await station.intakeIntent({
        schemaVersion: 1,
        intentId: `guest-app:${guest.reservationId}:${body.intentId}`,
        kind: body.kind,
        channel: 'chat',
        botId: 'guest-app',
        reservationId: guest.reservationId,
        ...(body.ticketId ? { ticketId: body.ticketId } : {}),
        occurredAt: station.clock.now().toISOString(),
        details: body.details ?? {},
        confidence: 1,
      }),
    );
    return c.json(
      { accepted: true, duplicate: result.duplicate, ticketId: result.ticketId },
      result.duplicate ? 200 : 202,
    );
  });

  return routes;
};
