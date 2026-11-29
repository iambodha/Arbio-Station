import { ErrorTypeSchema, IdempotencyKeySchema, operationById } from '@arbio-station/contracts';
import type { z } from 'zod';
import { endAccess, getAuth, problemOf } from '../auth/session';
import { API_URL } from '../clients/api/config';
import { GuestApiError, type GuestErrorType } from './errors';

/**
 * The one transport for guest calls (contract-driven, like staff/api/http.ts but separate):
 * - path, method and success status come from OPERATIONS in @arbio-station/contracts;
 * - `Authorization: Bearer <guest token>` from this tab's auth state; never logged;
 * - every non-GET needs the caller's Idempotency-Key (one per user intent, reused on retry);
 * - request bodies are checked against the operation's body schema before sending;
 * - every success body is parsed with the contract schema: a mismatch is an error, never data;
 * - errors are RFC 9457 problems (branch on `type`); a 401 ends guest access in this tab.
 */

export const REQUEST_TIMEOUT_MS = 45_000;

export interface RequestArgs {
  params?: Record<string, string>;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

export function pathFor(operationId: string, params: Record<string, string> = {}): string {
  return operationById(operationId).path.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined) throw new Error(`Missing path parameter ${key}`);
    return encodeURIComponent(value);
  });
}

const queryString = (query: RequestArgs['query']): string => {
  if (!query) return '';
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

async function problemFrom(res: Response): Promise<{ type: GuestErrorType; detail: string | undefined; retryAfterSeconds: number | undefined }> {
  let type: GuestErrorType = 'http_error';
  let detail: string | undefined;
  let retryAfterSeconds: number | undefined;
  try {
    const body = (await res.json()) as { type?: unknown; detail?: unknown; retryAfterSeconds?: unknown } | null;
    const parsed = ErrorTypeSchema.safeParse(body?.type);
    if (parsed.success) type = parsed.data;
    else if (body?.type === 'backup_code_window_closed') type = 'backup_code_window_closed';
    if (typeof body?.detail === 'string') detail = body.detail;
    if (typeof body?.retryAfterSeconds === 'number') retryAfterSeconds = body.retryAfterSeconds;
  } catch {
    /* not problem+json (gateway page): keep the HTTP status only */
  }
  if (type === 'http_error' && res.status === 501) type = 'not_implemented';
  const header = Number(res.headers.get('Retry-After'));
  if (retryAfterSeconds === undefined && Number.isFinite(header) && header > 0) retryAfterSeconds = header;
  return { type, detail, retryAfterSeconds };
}

export async function guestRequest<S extends z.ZodType>(operationId: string, schema: S, args: RequestArgs = {}): Promise<z.infer<S>> {
  const op = operationById(operationId);
  const token = getAuth().token;
  if (!token) throw new GuestApiError({ status: 401, type: 'no_token', operationId });

  const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}` };
  let body: string | undefined;
  if (op.method !== 'get') {
    if (!args.idempotencyKey || !IdempotencyKeySchema.safeParse(args.idempotencyKey).success) {
      throw new GuestApiError({ status: 0, type: 'invalid_request', operationId, detail: 'A valid Idempotency-Key is required.' });
    }
    headers['Idempotency-Key'] = args.idempotencyKey;
    headers['Content-Type'] = 'application/json';
    const raw = args.body ?? {};
    const parsed = op.body ? op.body.safeParse(raw) : null;
    if (parsed && !parsed.success) throw new GuestApiError({ status: 0, type: 'invalid_request', operationId, detail: 'The request does not match the contract.' });
    body = JSON.stringify(parsed ? parsed.data : raw);
  }

  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, args.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  args.signal?.addEventListener('abort', onAbort, { once: true });
  if (args.signal?.aborted) ctl.abort();

  const rawApiUrl = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_URL;
  const baseUrl = rawApiUrl === '' && typeof window !== 'undefined' ? '' : API_URL.replace(/\/$/, '');
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${pathFor(operationId, args.params)}${queryString(args.query)}`, {
      method: op.method.toUpperCase(),
      headers,
      body,
      credentials: 'omit',
      signal: ctl.signal,
    });
  } catch (e) {
    if (args.signal?.aborted) throw e;
    throw new GuestApiError({ status: 0, type: timedOut ? 'timeout' : 'network', operationId });
  } finally {
    clearTimeout(timer);
    args.signal?.removeEventListener('abort', onAbort);
  }

  if (!res.ok) {
    const p = await problemFrom(res);
    const err = new GuestApiError({ status: res.status, operationId, ...p });
    if (res.status === 401 && getAuth().token === token) endAccess(problemOf(err));
    throw err;
  }
  if (res.status !== op.success.status) throw new GuestApiError({ status: res.status, type: 'unexpected_status', operationId });
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new GuestApiError({ status: res.status, type: 'invalid_response', operationId });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new GuestApiError({ status: res.status, type: 'invalid_response', operationId });
  return parsed.data as z.infer<S>;
}
