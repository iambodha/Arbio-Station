import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';

/** Fixed-window limiter with a bounded key table (local-demo protection, not a WAF). */
export class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly now: () => number = Date.now, private readonly maxKeys = 10_000) {}

  take(key: string): boolean {
    const now = this.now();
    let entry = this.hits.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      if (!entry && this.hits.size >= this.maxKeys) this.prune(now);
      entry = { start: now, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.hits) if (now - entry.start >= this.windowMs) this.hits.delete(key);
    if (this.hits.size >= this.maxKeys) this.hits.clear();
  }
}

export const clientKey = (req: IncomingMessage): string => req.socket.remoteAddress ?? 'unknown';

export interface OriginPolicy { allowedOrigins: Set<string>; allowedHosts: Set<string> }

/** DNS-rebinding guard: Host must be one of the exact loopback/dev hosts. */
export function hostAllowed(req: IncomingMessage, policy: OriginPolicy): boolean {
  const host = req.headers.host;
  return typeof host === 'string' && policy.allowedHosts.has(host.toLowerCase());
}

/** Browsers always send Origin on CORS-relevant requests; when present it must match exactly. */
export function originAllowed(req: IncomingMessage, policy: OriginPolicy, requirePresent = false): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return !requirePresent;
  return typeof origin === 'string' && policy.allowedOrigins.has(origin);
}

export function hostGuard(policy: OriginPolicy) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!hostAllowed(req, policy)) { res.status(421).json({ error: 'host_not_allowed' }); return; }
    next();
  };
}

export function originGuard(policy: OriginPolicy) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!originAllowed(req, policy)) { res.status(403).json({ error: 'origin_not_allowed' }); return; }
    next();
  };
}

export function rateLimit(limiter: RateLimiter, scope: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!limiter.take(`${scope}:${clientKey(req)}`)) { res.status(429).json({ error: 'rate_limited' }); return; }
    next();
  };
}
