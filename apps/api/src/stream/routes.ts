import type { Clock } from '@arbio-station/tickets';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AppContext, AppEnv } from '../context.js';
import { type EventBus, noticeId, type StreamNotice } from './bus.js';

export const DEFAULT_HEARTBEAT_MS = 15_000;

export interface StreamRouteOptions {
  readonly bus: EventBus;
  readonly clock: Clock;
  readonly heartbeatMs?: number;
  /** Re-checks the caller's session (every heartbeat); false closes the stream. */
  readonly stillSignedIn: (c: AppContext) => Promise<boolean>;
}

/**
 * GET /stream (mounted behind requireStaff): server-sent events (CONTRACTS.md §6).
 * - `ready` once subscribed; with `Last-Event-ID` first the missed notices from the replay
 *   window, or `reset` when they are not in it any more (refetch everything once).
 * - `event` per committed change (`StreamNotice`, id = "streamId:seq").
 * - `heartbeat` every heartbeatMs; before each one the session is checked again, and a
 *   signed-out or expired session gets the stream closed.
 */
export const streamRoutes = (options: StreamRouteOptions): Hono<AppEnv> => {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const routes = new Hono<AppEnv>();
  routes.get('/', (c) =>
    streamSSE(c, async (stream) => {
      const at = () => JSON.stringify({ at: options.clock.now().toISOString() });
      const send = (notice: StreamNotice) =>
        stream.writeSSE({ event: 'event', id: noticeId(notice), data: JSON.stringify(notice) });
      // Notices published while the replay is written are queued, so nothing is lost or doubled.
      let live = false;
      const queued: StreamNotice[] = [];
      const unsubscribe = options.bus.subscribe((notice) => {
        if (!live) {
          queued.push(notice);
          return;
        }
        send(notice).catch(() => unsubscribe());
      });
      stream.onAbort(unsubscribe);
      try {
        await stream.writeSSE({ event: 'ready', data: at() });
        const lastEventId = c.req.header('last-event-id');
        const seen = new Set<string>();
        if (lastEventId) {
          const missed = options.bus.since(lastEventId, options.clock.now().getTime());
          if (missed === null) {
            await stream.writeSSE({ event: 'reset', data: at() });
          } else {
            for (const n of missed) {
              seen.add(noticeId(n));
              await send(n);
            }
          }
        }
        for (const n of queued.splice(0)) if (!seen.has(noticeId(n))) await send(n);
        live = true;
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(heartbeatMs);
          if (stream.aborted || stream.closed) break;
          if (!(await options.stillSignedIn(c))) break;
          await stream.writeSSE({ event: 'heartbeat', data: at() });
        }
      } finally {
        unsubscribe();
      }
    }),
  );
  return routes;
};
