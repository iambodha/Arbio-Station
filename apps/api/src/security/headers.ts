import type { RequestHandler } from 'express';
import type { HelmetOptions } from 'helmet';
import { onHeaders } from '../http/headers.js';

/**
 * Security headers for a JSON API: nothing may be framed, sniffed, embedded or cached.
 * HSTS is sent always; browsers ignore it on plain http (local dev).
 * Produced by helmet (app.ts: `app.use(helmet(HELMET_OPTIONS), permissionsPolicy())`); this is
 * the resulting set, pinned by test/hardening.test.ts. It is the set the Hono shell sent, except
 * that helmet serialises CSP directives with ";" instead of "; " (same policy per CSP3:
 * `serialized-policy = directive *( OWS ";" [ OWS directive ] )`).
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'",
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

/**
 * helmet 8 configured for exactly SECURITY_HEADERS (minus Permissions-Policy, which helmet does
 * not set). Every helmet header is named, so a helmet default change cannot slip in unnoticed.
 */
export const HELMET_OPTIONS: Readonly<HelmetOptions> = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  originAgentCluster: true,
  referrerPolicy: { policy: 'no-referrer' },
  strictTransportSecurity: { maxAge: 63_072_000, includeSubDomains: true, preload: false },
  xContentTypeOptions: true,
  xDnsPrefetchControl: { allow: false },
  xDownloadOptions: true,
  xFrameOptions: { action: 'deny' },
  xPermittedCrossDomainPolicies: { permittedPolicies: 'none' },
  xPoweredBy: true,
  xXssProtection: true,
};

const PERMISSIONS_POLICY = SECURITY_HEADERS['Permissions-Policy'] as string;

/** Permissions-Policy (no helmet option): no camera, microphone or geolocation. */
export const permissionsPolicy = (): RequestHandler => (_req, res, next) => {
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  next();
};

/** Responses can carry personal data or session state: never store them in caches. */
export const noStore = (): RequestHandler => (_req, res, next) => {
  onHeaders(res, () => {
    if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  });
  next();
};
