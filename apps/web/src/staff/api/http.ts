import { OPERATIONS, ProblemDetailsSchema, IdempotencyKeySchema, type OperationDef } from '@arbio-station/contracts';
import type { z } from 'zod';
import type { Problem } from '../types';

export interface ApiOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  onSessionInvalidated?: () => void;
  retryMs?: number;
  staleMs?: number;
  runTimeoutMs?: number;
}
export const problem = (status: number, title: string, detail?: string): Problem => ({ type: 'about:blank', status, title, detail });
export function operation(id: string): OperationDef {
  const op = OPERATIONS.find(o => o.operationId === id);
  if (!op) throw new Error(`Unknown operation ${id}`);
  return op;
}
export function pathFor(id: string, params: Record<string, string> = {}) {
  return operation(id).path.replace(/\{([^}]+)\}/g, (_, key: string) => {
    if (!(key in params)) throw new Error(`Missing path parameter ${key}`);
    return encodeURIComponent(params[key]!);
  });
}
export class Http {
  readonly fetcher: typeof fetch;
  readonly base: string;
  private lifetime = new AbortController();
  reset() { this.lifetime.abort(); this.lifetime = new AbortController(); }
  constructor(readonly options: ApiOptions) {
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.base = (options.baseUrl ?? '').replace(/\/$/, '');
  }
  async check(response: Response, operationId: string) {
    if (response.ok) return;
    let payload: Partial<Problem> = {};
    try { const parsed = ProblemDetailsSchema.safeParse(await response.json()); if (parsed.success) payload = parsed.data; } catch { /* Non-JSON gateway error. */ }
    if (response.status === 401) this.options.onSessionInvalidated?.();
    throw {
      ...problem(response.status, response.status === 501 ? 'Endpoint not implemented yet' : response.statusText || 'Request failed'),
      ...payload, status: response.status, operationId,
      ...(response.status === 501 ? { title: 'Endpoint not implemented yet' } : {}),
      ...(response.headers.get('Retry-After') ? { retryAfterSeconds: Number(response.headers.get('Retry-After')) || undefined } : {}),
    } satisfies Problem;
  }
  async request<T extends z.ZodType>(id: string, schema: T, args: {
    params?: Record<string, string>; query?: URLSearchParams; body?: unknown; key?: string; etag?: string; signal?: AbortSignal;
  } = {}): Promise<{ data: z.infer<T>; etag: string | null }> {
    const op = operation(id);
    const headers = new Headers({ Accept: 'application/json' });
    if (op.method !== 'get') {
      if (!IdempotencyKeySchema.safeParse(args.key).success) throw problem(422, 'A valid idempotency key is required');
      headers.set('Idempotency-Key', args.key!);
      headers.set('Content-Type', 'application/json');
    }
    if (op.ifMatch) {
      if (!args.etag) throw problem(412, 'Refresh this case before acting');
      headers.set('If-Match', args.etag);
    } else if (args.etag) {
      headers.set('If-Match', args.etag);
    }
    let body: unknown = args.body;
    if (op.body) {
      const parsed = op.body.safeParse(body);
      if (!parsed.success) throw problem(422, 'Please check the request', parsed.error.message);
      body = parsed.data;
    }
    const signal = args.signal ? AbortSignal.any([args.signal, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    let response: Response;
    try {
      const query = args.query?.toString();
      response = await this.fetcher(this.base + pathFor(id, args.params) + (query ? `?${query}` : ''), {
        method: op.method.toUpperCase(), credentials: 'include', headers,
        ...(op.method !== 'get' ? { body: JSON.stringify(body) } : {}), signal,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw problem(0, 'Connection failed', 'The request outcome may be unknown. Retry the same intent.');
    }
    try { await this.check(response, id); } catch (e) { signal.throwIfAborted(); throw e; }
    signal.throwIfAborted();
    if (response.status !== op.success.status) throw problem(502, 'Unexpected API success status', `Expected ${op.success.status} for ${id}, received ${response.status}.`);
    try { const data = schema.parse(await response.json()); signal.throwIfAborted(); return { data, etag: response.headers.get('ETag') }; }
    catch { signal.throwIfAborted(); throw problem(502, 'Invalid API response', `Response did not match ${id}.`); }
  }
}
