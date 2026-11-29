import { SimulatedClock } from '@arbio-station/tickets';
import { describe, expect, it } from 'vitest';
import { createMemoryRateLimiter } from '../src/security/rate-limit.js';

const NOW = new Date('2026-11-28T10:00:00.000Z');

describe('memory rate limiter bounds', () => {
  it('stops adding distinct keys at the cap instead of growing without bound', () => {
    const clock = new SimulatedClock(NOW);
    const limiter = createMemoryRateLimiter(clock, 3);
    const rule = { windowMs: 60_000, max: 10 };
    for (const key of ['a', 'b', 'c']) {
      expect(limiter.consume(key, rule)).toMatchObject({ allowed: true });
    }
    const flood = limiter.consume('d', rule);
    expect(flood.allowed).toBe(false);
    expect(flood.retryAfterSeconds).toBe(60);
    expect(limiter.consume('a', rule).allowed).toBe(true);
  });

  it('expires each window by the window length it was created with', () => {
    const clock = new SimulatedClock(NOW);
    const limiter = createMemoryRateLimiter(clock, 2);
    expect(limiter.consume('short', { windowMs: 1_000, max: 1 }).allowed).toBe(true);
    expect(limiter.consume('long', { windowMs: 60_000, max: 1 }).allowed).toBe(true);
    clock.set(new Date(NOW.getTime() + 1_500));
    expect(limiter.consume('new', { windowMs: 60_000, max: 1 }).allowed).toBe(true);
    expect(limiter.consume('another', { windowMs: 60_000, max: 1 }).allowed).toBe(false);
  });
});
