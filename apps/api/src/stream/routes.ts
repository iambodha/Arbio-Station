import type { Clock } from '@arbio-station/tickets';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AppEnv } from '../context.js';
import type { EventBus } from './bus.js';

export const DEFAULT_HEARTBEAT_MS = 15_000;

export interface StreamRouteOptions {
  readonly bus: EventBus;
  readonly clock: Clock;
  readonly heartbeatMs?: number;
}

/**
 * GET /stream (mounted behind requireStaff): server-sent events.
 * - `ready` once subscribed, then `event` per committed event ({ streamId, seq, type,
 *   occurredAt }, id = "streamId:seq"), and `heartbeat` every heartbeatMs to keep proxies open.
 */
export const streamRoutes = (options: StreamRouteOptions): Hono<AppEnv> => {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const routes = new Hono<AppEnv>();
  routes.get('/', (c) =>
    streamSSE(c, async (stream) => {
      const unsubscribe = options.bus.subscribe((notice) => {
        stream
          .writeSSE({
            event: 'event',
            id: `${notice.streamId}:${notice.seq}`,
            data: JSON.stringify(notice),
          })
          .catch(() => unsubscribe());
      });
      stream.onAbort(unsubscribe);
      try {
        await stream.writeSSE({
          event: 'ready',
          data: JSON.stringify({ at: options.clock.now().toISOString() }),
        });
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(heartbeatMs);
          if (stream.aborted || stream.closed) break;
          await stream.writeSSE({
            event: 'heartbeat',
            data: JSON.stringify({ at: options.clock.now().toISOString() }),
          });
        }
      } finally {
        unsubscribe();
      }
    }),
  );
  return routes;
};
