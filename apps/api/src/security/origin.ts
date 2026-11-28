import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from '../context.js';
import { ApiError } from '../errors.js';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Strict origin allowlist (ALLOWED_ORIGINS), before CORS:
 * - a request with an Origin header that is not on the list → 403 ORIGIN_NOT_ALLOWED
 *   (including preflights), so a disallowed site cannot even reach a handler;
 * - a state-changing request that carries cookies must name an allowed Origin (CSRF guard;
 *   browsers always send Origin on such requests, server-to-server callers send no cookies).
 * Requests without Origin and without cookies (webhooks, curl) pass.
 */
export const originGuard =
  (allowed: readonly string[]): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowed.includes(origin)) {
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origin not allowed');
    }
    if (origin === undefined && UNSAFE.has(c.req.method) && c.req.header('cookie')) {
      throw new ApiError(
        403,
        'ORIGIN_NOT_ALLOWED',
        'Origin header required for cookie-authenticated requests',
      );
    }
    await next();
  };

/** CORS for the allowlisted origins only, with credentials (staff session cookies). */
export const corsPolicy = (allowed: readonly string[]): MiddlewareHandler<AppEnv> =>
  cors({
    origin: (origin) => (allowed.includes(origin) ? origin : null),
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      // v1 conventions (ADR 0005): idempotent mutations, optimistic concurrency, SSE resume.
      'Idempotency-Key',
      'If-Match',
      'Last-Event-ID',
    ],
    exposeHeaders: ['X-Request-Id', 'Retry-After', 'ETag', 'Location', 'Idempotency-Replayed'],
    maxAge: 600,
  });
