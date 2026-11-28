import { isIP } from 'node:net';
import type { AppContext } from '../context.js';

const remoteAddressOf = (env: unknown): string | null => {
  if (typeof env !== 'object' || env === null || !('incoming' in env)) return null;
  const incoming = (env as { incoming?: { socket?: { remoteAddress?: unknown } } }).incoming;
  const address = incoming?.socket?.remoteAddress;
  return typeof address === 'string' ? address : null;
};

/**
 * Client IP for rate limiting and session records.
 * - Default: the TCP peer address from @hono/node-server (clients cannot spoof it).
 * - TRUST_PROXY=true: the last X-Forwarded-For hop, i.e. the address the (single) trusted
 *   reverse proxy saw. Only enable it when the API is reachable through that proxy alone.
 * Falls back to "unknown" (one shared bucket) when neither is available, e.g. in-process tests.
 */
export const createClientIpResolver =
  (trustProxy: boolean) =>
  (c: AppContext): string => {
    if (trustProxy) {
      const hops = (c.req.header('x-forwarded-for') ?? '')
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h.length > 0);
      const last = hops.at(-1);
      if (last && isIP(last) !== 0) return last;
    }
    return remoteAddressOf(c.env) ?? 'unknown';
  };
