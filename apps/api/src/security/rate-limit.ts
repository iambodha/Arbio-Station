import type { Clock } from '@arbio-station/tickets';
import type { MiddlewareHandler } from 'hono';
import type { AppContext, AppEnv } from '../context.js';
import { ApiError } from '../errors.js';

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
  /** Read-only: has `key` already used up `rule` in its current window? (counts nothing) */
  peek(key: string, rule: RateLimitRule): { blocked: boolean; retryAfterSeconds: number };
}

/** Defaults (per client IP). Login is the tightest: 5 attempts per minute. */
export const RATE_LIMITS = {
  signIn: { windowMs: 60_000, max: 5 },
  twoFactor: { windowMs: 60_000, max: 10 },
  auth: { windowMs: 60_000, max: 60 },
  guest: { windowMs: 60_000, max: 240 },
  /** One-time enrolment links (token guessing). */
  enrollment: { windowMs: 60_000, max: 20 },
  /** POST /intake/guest-token (voice server): one per verified call is the normal rate. */
  guestToken: { windowMs: 60_000, max: 20 },
  /** POST /guest/sessions: booking reference + last name, per IP and per reference. */
  guestSession: { windowMs: 15 * 60_000, max: 5 },
  /** POST /guest/sessions: failed attempts per reference across ALL IPs (distributed guessing). */
  guestSessionRefFail: { windowMs: 60 * 60_000, max: 30 },
} as const satisfies Record<string, RateLimitRule>;

const MAX_KEYS = 50_000;

export const createMemoryRateLimiter = (clock: Clock): RateLimiter => {
  const windows = new Map<string, { start: number; count: number; windowMs: number }>();
  // Each entry expires by its own window, not the caller's rule.
  const prune = (now: number) => {
    for (const [k, w] of windows) if (now - w.start >= w.windowMs) windows.delete(k);
  };
  return {
    peek: (key, rule) => {
      const now = clock.now().getTime();
      const w = windows.get(key);
      if (!w || now - w.start >= w.windowMs || w.count < rule.max) {
        return { blocked: false, retryAfterSeconds: 0 };
      }
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((w.start + w.windowMs - now) / 1000)),
      };
    },
    consume: (key, rule) => {
      const now = clock.now().getTime();
      if (windows.size > MAX_KEYS) prune(now);
      const current = windows.get(key);
      if (!current || now - current.start >= rule.windowMs) {
        windows.set(key, { start: now, count: 1, windowMs: rule.windowMs });
        return { allowed: true, remaining: rule.max - 1, retryAfterSeconds: 0 };
      }
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((current.start + rule.windowMs - now) / 1000),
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
  readonly keyOf: (c: AppContext) => string;
}

export const rateLimit =
  ({ limiter, rule, bucket, keyOf }: RateLimitOptions): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    if (c.req.method === 'OPTIONS') return next();
    const decision = limiter.consume(`${bucket}:${keyOf(c)}`, rule);
    if (!decision.allowed) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', {
        'Retry-After': String(decision.retryAfterSeconds),
      });
    }
    await next();
  };
