import type { Clock } from '@arbio-station/tickets';
import { type RequestHandler, Router } from 'express';
import { staffActorOf } from '../context.js';
import { ApiError } from '../errors.js';
import { openSse } from '../http/sse.js';
import type { EventBus } from './bus.js';

export const DEFAULT_HEARTBEAT_MS = 15_000;
export const DEFAULT_MAX_STREAM_CONNECTIONS = 100;
export const DEFAULT_MAX_CONNECTIONS_PER_STAFF = 10;
export const DEFAULT_MAX_STREAM_DURATION_MS = 30 * 60_000;
/** Notices are small; a client this far behind is disconnected and refetches after reconnect. */
const MAX_STREAM_QUEUED_BYTES = 64 * 1024;
const MAX_STREAM_QUEUED_FRAMES = 100;

export interface StreamRouteOptions {
  readonly bus: EventBus;
  readonly clock: Clock;
  readonly requireStaff: RequestHandler;
  readonly heartbeatMs?: number;
  readonly maxConnections?: number;
  readonly maxConnectionsPerStaff?: number;
  readonly maxDurationMs?: number;
}

/**
 * GET /stream (mounted behind requireStaff): server-sent events.
 * - `ready` once subscribed, then `event` per committed event ({ streamId, seq, type,
 *   occurredAt }, id = "streamId:seq"), and `heartbeat` every heartbeatMs to keep proxies open.
 * No replay: the bus is in-process and notices are ids only, clients refetch after a reconnect.
 */
export const streamRoutes = (options: StreamRouteOptions): Router => {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_STREAM_CONNECTIONS;
  const maxConnectionsPerStaff =
    options.maxConnectionsPerStaff ?? DEFAULT_MAX_CONNECTIONS_PER_STAFF;
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_STREAM_DURATION_MS;
  let activeConnections = 0;
  const perStaff = new Map<string, number>();
  const routes = Router({ caseSensitive: true, strict: true });
  routes.get('/', options.requireStaff, (_req, res) => {
    const actor = staffActorOf(res);
    const staffCount = perStaff.get(actor.staffId) ?? 0;
    if (activeConnections >= maxConnections || staffCount >= maxConnectionsPerStaff) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many open streams, try again later', {
        'Retry-After': '5',
      });
    }
    activeConnections += 1;
    perStaff.set(actor.staffId, staffCount + 1);
    const sse = openSse(res, {
      maxQueuedBytes: MAX_STREAM_QUEUED_BYTES,
      maxQueuedFrames: MAX_STREAM_QUEUED_FRAMES,
    });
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
    heartbeat.unref();
    const maxDuration = setTimeout(() => {
      sse.close();
    }, maxDurationMs);
    maxDuration.unref();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      clearTimeout(maxDuration);
      unsubscribe();
      activeConnections -= 1;
      const remaining = (perStaff.get(actor.staffId) ?? 1) - 1;
      if (remaining <= 0) perStaff.delete(actor.staffId);
      else perStaff.set(actor.staffId, remaining);
    };
    sse.onClose(cleanup);
    sse.send({ event: 'ready', data: JSON.stringify({ at: options.clock.now().toISOString() }) });
  });
  return routes;
};
