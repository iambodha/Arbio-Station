import { Hono } from 'hono';
import type { AppContext, AppEnv } from '../context.js';
import { ApiError, errorBody } from '../errors.js';
import { type Auth, CLIENT_IP_HEADER } from './better-auth.js';

/**
 * The only Better Auth endpoints reachable over HTTP. Everything else under /auth (sign-up,
 * update-user, change-email, 2FA disable, backup codes, email OTP, …) answers 404.
 * Staff accounts are provisioned by the seed script, never by self-service sign-up.
 */
export const AUTH_ROUTES = [
  { method: 'POST', path: '/sign-in/email' },
  { method: 'POST', path: '/sign-out' },
  { method: 'GET', path: '/get-session' },
  { method: 'POST', path: '/two-factor/enable' },
  { method: 'POST', path: '/two-factor/get-totp-uri' },
  { method: 'POST', path: '/two-factor/verify-totp' },
] as const;

const STATUS_CODE: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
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

/** Better Auth answers `{ code, message }`; the API answers `{ error: { code, message } }`. */
const normalize = async (res: Response): Promise<Response> => {
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return res;
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  let body: unknown = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    return new Response(text, { status: res.status, headers });
  }
  if (res.status >= 400) {
    const code =
      isRecord(body) && typeof body.code === 'string'
        ? body.code
        : (STATUS_CODE[res.status] ?? 'BAD_REQUEST');
    const message =
      isRecord(body) && typeof body.message === 'string' ? body.message : 'Request failed';
    return new Response(JSON.stringify(errorBody(code, message)), { status: res.status, headers });
  }
  return new Response(JSON.stringify(stripTokens(body)), { status: res.status, headers });
};

export const authRoutes = (auth: Auth, clientIp: (c: AppContext) => string): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  const forward = async (c: AppContext): Promise<Response> => {
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_IP_HEADER);
    headers.set(CLIENT_IP_HEADER, clientIp(c));
    const request = new Request(c.req.raw, { headers });
    return normalize(await auth.handler(request));
  };
  for (const route of AUTH_ROUTES) routes.on(route.method, route.path, forward);
  routes.all('*', () => {
    throw new ApiError(404, 'NOT_FOUND', 'Not found');
  });
  return routes;
};
