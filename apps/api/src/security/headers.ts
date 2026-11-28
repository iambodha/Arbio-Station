import type { RequestHandler } from 'express';
import { onHeaders } from '../http/headers.js';

/**
 * Security headers for a JSON API: nothing may be framed, sniffed, embedded or cached.
 * HSTS is sent always; browsers ignore it on plain http (local dev).
 * (The same set Hono's secureHeaders produced with our options, incl. its defaults.)
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-site',
  'Origin-Agent-Cluster': '?1',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'X-Download-Options': 'noopen',
  'X-Frame-Options': 'DENY',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'X-XSS-Protection': '0',
};

/** Sets them on every response (overriding a handler's value) and drops X-Powered-By. */
export const securityHeaders = (): RequestHandler => (_req, res, next) => {
  onHeaders(res, () => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    res.removeHeader('X-Powered-By');
  });
  next();
};

/** Responses can carry personal data or session state: never store them in caches. */
export const noStore = (): RequestHandler => (_req, res, next) => {
  onHeaders(res, () => {
    if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  });
  next();
};
