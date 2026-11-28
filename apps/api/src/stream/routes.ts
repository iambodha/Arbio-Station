import type { Clock } from '@arbio-station/tickets';
import { Router } from 'express';
import { openSse } from '../http/sse.js';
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
 * No replay: the bus is in-process and notices are ids only, clients refetch after a reconnect.
 */
export const streamRoutes = (options: StreamRouteOptions): Router => {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const routes = Router({ caseSensitive: true, strict: true });
  routes.get('/', (_req, res) => {
    const sse = openSse(res);
    const unsubscribe = options.bus.subscribe((notice) => {
      if (
        !sse.send({
          event: 'event',
          id: `${notice.streamId}:${notice.seq}`,
          data: JSON.stringify(notice),
        })
      ) {
        unsubscribe();
      }
    });
    const heartbeat = setInterval(() => {
      sse.send({
        event: 'heartbeat',
        data: JSON.stringify({ at: options.clock.now().toISOString() }),
      });
    }, heartbeatMs);
    sse.onClose(() => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    sse.send({ event: 'ready', data: JSON.stringify({ at: options.clock.now().toISOString() }) });
  });
  return routes;
};
