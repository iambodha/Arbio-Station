import { isIP } from 'node:net';
import type { Request } from 'express';
import { headerOf } from '../http/request.js';

/** Resolves the client IP of a request. */
export type ClientIpResolver = (req: Request) => string;

/**
 * Client IP for rate limiting and session records.
 * - Default: the TCP peer address of the socket (clients cannot spoof it).
 * - TRUST_PROXY=true: the last X-Forwarded-For hop, i.e. the address the (single) trusted
 *   reverse proxy saw. Only enable it when the API is reachable through that proxy alone.
 * Falls back to "unknown" (one shared bucket) when neither is available.
 * (Express' own `trust proxy` setting stays off: req.ip is not used.)
 */
export const createClientIpResolver =
  (trustProxy: boolean): ClientIpResolver =>
  (req) => {
    if (trustProxy) {
      const hops = (headerOf(req, 'x-forwarded-for') ?? '')
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h.length > 0);
      const last = hops.at(-1);
      if (last && isIP(last) !== 0) return last;
    }
    const address = req.socket?.remoteAddress;
    return typeof address === 'string' ? address : 'unknown';
  };
