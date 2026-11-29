import type { Clock } from '@arbio-station/tickets';
import type { RequestHandler } from 'express';
import { ApiError, isV1Path, ProblemError } from '../errors.js';
import { requestPath } from '../http/request.js';
import type { ClientIpResolver } from './client-ip.js';

/**
 * Local rate limiter (fixed window per key, in memory). Works without an Aikido token; Zen's
 * cloud-configured limits come on top when AIKIDO_TOKEN is set. One process = one limiter; for
 * several instances put a shared store behind the RateLimiter interface.
 */

export interface RateLimitRule {
  readonly windowMs: number;
  readonly max: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, rule: RateLimitRule): RateLimitDecision;
}

/** Defaults (per client IP). Login is the tightest: 5 attempts per minute. */
export const RATE_LIMITS = {
  signIn: { windowMs: 60_000, max: 5 },
  twoFactor: { windowMs: 60_000, max: 10 },
  auth: { windowMs: 60_000, max: 60 },
  /** Guest portal SPA loads stay/cases/requests/notifications/events/conversations across tabs. */
  guest: { windowMs: 60_000, max: 600 },
  /** POST /intake/guest-token (voice server): one per verified call is the normal rate. */
  guestToken: { windowMs: 60_000, max: 20 },
  conversations: { windowMs: 60_000, max: 60 },
  intake: { windowMs: 60_000, max: 120 },
  api: { windowMs: 60_000, max: 600 },
} as const satisfies Record<string, RateLimitRule>;

const MAX_KEYS = 50_000;

interface WindowEntry {
  readonly start: number;
  readonly windowMs: number;
  count: number;
}

export const createMemoryRateLimiter = (clock: Clock, maxKeys = MAX_KEYS): RateLimiter => {
  const windows = new Map<string, WindowEntry>();
  /** Drops expired windows; returns when the oldest remaining window expires. */
  const prune = (now: number): number => {
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const [k, w] of windows) {
      const expires = w.start + w.windowMs;
      if (expires <= now) windows.delete(k);
      else nextExpiry = Math.min(nextExpiry, expires);
    }
    return nextExpiry;
  };
  return {
    consume: (key, rule) => {
      const now = clock.now().getTime();
      const current = windows.get(key);
      if (!current && windows.size >= maxKeys) {
        const nextExpiry = prune(now);
        if (windows.size >= maxKeys) {
          return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, Math.ceil((nextExpiry - now) / 1000)),
          };
        }
      }
      if (!current || now - current.start >= current.windowMs) {
        windows.set(key, { start: now, windowMs: rule.windowMs, count: 1 });
        return { allowed: true, remaining: rule.max - 1, retryAfterSeconds: 0 };
      }
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((current.start + current.windowMs - now) / 1000),
      );
      if (current.count >= rule.max) return { allowed: false, remaining: 0, retryAfterSeconds };
      current.count += 1;
      return { allowed: true, remaining: rule.max - current.count, retryAfterSeconds: 0 };
    },
  };
};

export interface RateLimitOptions {
  readonly limiter: RateLimiter;
  readonly rule: RateLimitRule;
  /** Separates counters of different limits for the same client. */
  readonly bucket: string;
  readonly keyOf: ClientIpResolver;
}

export const rateLimit =
  ({ limiter, rule, bucket, keyOf }: RateLimitOptions): RequestHandler =>
  (req, _res, next) => {
    if (req.method === 'OPTIONS') return next();
    const decision = limiter.consume(`${bucket}:${keyOf(req)}`, rule);
    if (!decision.allowed) {
      const headers = { 'Retry-After': String(decision.retryAfterSeconds) };
      if (isV1Path(requestPath(req))) {
        throw new ProblemError('rate_limited', 429, 'Too many requests, try again later', {
          headers,
        });
      }
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', headers);
    }
    next();
  };
