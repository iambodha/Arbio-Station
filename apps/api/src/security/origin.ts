import type { RequestHandler } from 'express';
import { ApiError } from '../errors.js';
import { onHeaders } from '../http/headers.js';
import { headerOf } from '../http/request.js';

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
  (allowed: readonly string[]): RequestHandler =>
  (req, _res, next) => {
    const origin = headerOf(req, 'origin');
    if (origin !== undefined && !allowed.includes(origin)) {
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origin not allowed');
    }
    if (origin === undefined && UNSAFE.has(req.method) && headerOf(req, 'cookie')) {
      throw new ApiError(
        403,
        'ORIGIN_NOT_ALLOWED',
        'Origin header required for cookie-authenticated requests',
      );
    }
    next();
  };

const ALLOW_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].join(',');
const ALLOW_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Request-Id',
  // v1 conventions (ADR 0005): idempotent mutations, optimistic concurrency, SSE resume.
  'Idempotency-Key',
  'If-Match',
  'Last-Event-ID',
].join(',');
const EXPOSE_HEADERS = [
  'X-Request-Id',
  'Retry-After',
  'ETag',
  'Location',
  'Idempotency-Replayed',
].join(',');
const MAX_AGE_SECONDS = '600';

/**
 * CORS for the allowlisted origins only, with credentials (staff session cookies).
 * Every OPTIONS request is answered here with 204 (preflight); other requests get the
 * allow/expose headers and `Vary: Origin`.
 */
export const corsPolicy =
  (allowed: readonly string[]): RequestHandler =>
  (req, res, next) => {
    const origin = headerOf(req, 'origin') ?? '';
    if (allowed.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Expose-Headers', EXPOSE_HEADERS);
    if (req.method === 'OPTIONS') {
      res.vary('Origin');
      res.setHeader('Access-Control-Max-Age', MAX_AGE_SECONDS);
      res.setHeader('Access-Control-Allow-Methods', ALLOW_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOW_HEADERS);
      res.vary('Access-Control-Request-Headers');
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Length');
      res.status(204).end();
      return;
    }
    onHeaders(res, () => res.vary('Origin'));
    next();
  };
