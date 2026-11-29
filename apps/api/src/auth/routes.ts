import { type ErrorType, errorTitle, type ProblemDetails } from '@arbio-station/contracts';
import { toNodeHandler } from 'better-auth/node';
import { type Request, type RequestHandler, type Response, Router } from 'express';
import { ApiError, errorBody } from '../errors.js';
import { rawBodyOf } from '../http/body.js';
import { requestPath } from '../http/request.js';
import type { ClientIpResolver } from '../security/client-ip.js';
import { AUTH_BASE_PATH, type Auth, CLIENT_IP_HEADER } from './better-auth.js';

/**
 * Strict allowlist of Better Auth HTTP endpoints (TOTP + Vonage Verify v2 login & step-up).
 * Everything else under /auth (sign-up, update-user, change-email, 2FA disable, backup codes,
 * generic email OTP, …) answers 404. Staff accounts are provisioned server-side only.
 */
export const AUTH_ROUTES = [
  { method: 'POST', path: '/sign-in/email' },
  { method: 'POST', path: '/sign-out' },
  { method: 'GET', path: '/get-session' },
  { method: 'POST', path: '/two-factor/enable' },
  { method: 'POST', path: '/two-factor/get-totp-uri' },
  { method: 'POST', path: '/two-factor/verify-totp' },
  { method: 'POST', path: '/two-factor/vonage/send' },
  { method: 'POST', path: '/two-factor/vonage/verify' },
  { method: 'POST', path: '/two-factor/vonage/step-up/send' },
  { method: 'POST', path: '/two-factor/vonage/step-up/verify' },
] as const;
export type AuthRoutePath = (typeof AUTH_ROUTES)[number]['path'];

const STATUS_CODE: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
  503: 'ADAPTER_UNAVAILABLE',
};

const PROBLEM_TYPE: Readonly<Record<number, ErrorType>> = {
  400: 'bad_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'unprocessable',
  429: 'rate_limited',
  503: 'adapter_unavailable',
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Session tokens stay in httpOnly cookies: never echo them in JSON bodies. */
const stripTokens = (body: unknown): unknown => {
  if (!isRecord(body)) return body;
  const { token: _token, ...rest } = body;
  if (isRecord(rest.session)) {
    const { token: _sessionToken, ...session } = rest.session;
    return { ...rest, session };
  }
  return rest;
};

/** How a Better Auth error is shown: legacy `{ error: { code, message } }`, or problem+json. */
type ErrorRenderer = (
  status: number,
  code: string,
  message: string,
) => { readonly body: unknown; readonly contentType?: string };

const legacyError: ErrorRenderer = (_status, code, message) => ({ body: errorBody(code, message) });

const v1Error =
  (req: Request, res: Response): ErrorRenderer =>
  (status, _code, message) => {
    const type = PROBLEM_TYPE[status] ?? (status >= 500 ? 'internal_error' : 'bad_request');
    const body: ProblemDetails = {
      type,
      title: errorTitle(type),
      status,
      ...(status < 500 ? { detail: message } : {}),
      instance: requestPath(req),
      requestId: res.locals.requestId ?? 'unknown',
      ...(res.locals.operation ? { operationId: res.locals.operation.operationId } : {}),
    };
    return { body, contentType: 'application/problem+json' };
  };

/** Better Auth answers `{ code, message }`; the API answers in its own error shape. */
const normalize = async (res: globalThis.Response, render: ErrorRenderer) => {
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return res;
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  let body: unknown = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    return new globalThis.Response(text, { status: res.status, headers });
  }
  if (res.status >= 400) {
    const code =
      isRecord(body) && typeof body.code === 'string'
        ? body.code
        : (STATUS_CODE[res.status] ?? 'BAD_REQUEST');
    const message =
      isRecord(body) && typeof body.message === 'string' ? body.message : 'Request failed';
    const rendered = render(res.status, code, message);
    if (rendered.contentType) headers.set('content-type', rendered.contentType);
    return new globalThis.Response(JSON.stringify(rendered.body), {
      status: res.status,
      headers,
    });
  }
  return new globalThis.Response(JSON.stringify(stripTokens(body)), {
    status: res.status,
    headers,
  });
};

/**
 * Express handler for one allowlisted Better Auth endpoint (`better-auth/node` toNodeHandler).
 * Wherever it is mounted (/auth or /v1/auth) Better Auth sees `/auth<path>`; the API sets the
 * client IP header itself (a client-sent value is overwritten) and passes the exact body text.
 */
export const betterAuthHandler =
  (
    auth: Auth,
    clientIp: ClientIpResolver,
    path: AuthRoutePath,
    style: 'legacy' | 'v1' = 'legacy',
  ): RequestHandler =>
  (req, res) => {
    req.headers[CLIENT_IP_HEADER] = clientIp(req);
    // The stream was read by the body limit: hand Better Auth the exact text it carried.
    const raw = rawBodyOf(req);
    req.body = raw === '' ? undefined : raw;
    const render = style === 'v1' ? v1Error(req, res) : legacyError;
    return toNodeHandler(async (request: globalThis.Request) => {
      const url = new URL(request.url);
      url.pathname = `${AUTH_BASE_PATH}${path}`;
      const forwarded = new globalThis.Request(url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        duplex: 'half',
      } as RequestInit);
      return normalize(await auth.handler(forwarded), render);
    })(req, res);
  };

/** /auth: the allowlisted Better Auth endpoints; every other /auth path answers 404. */
export const authRoutes = (auth: Auth, clientIp: ClientIpResolver): Router => {
  const routes = Router({ caseSensitive: true, strict: true });
  for (const route of AUTH_ROUTES) {
    const handler = betterAuthHandler(auth, clientIp, route.path);
    if (route.method === 'GET') routes.get(route.path, handler);
    else routes.post(route.path, handler);
  }
  routes.use(() => {
    throw new ApiError(404, 'NOT_FOUND', 'Not found');
  });
  return routes;
};
