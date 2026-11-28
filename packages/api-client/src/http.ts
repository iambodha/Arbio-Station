/** Shared fetch plumbing: base URL, JSON bodies and the API's typed error envelope. */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  /** API base URL, e.g. http://localhost:8787 (no trailing slash needed). */
  readonly baseUrl: string;
  /** Defaults to globalThis.fetch. */
  readonly fetch?: FetchLike;
  /** Extra headers on every request (e.g. a Cookie header when running in Node). */
  readonly headers?: Record<string, string>;
}

/** `{ error: { code, message, issues? } }` from the API, or a transport problem. */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: unknown = undefined,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export const joinUrl = (baseUrl: string, path: string): string =>
  `${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;

export interface RequestSpec {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  /** Already-serialised body (signing needs the exact bytes) or a value to JSON-encode. */
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly headers?: Record<string, string>;
  /** Statuses that are not errors (default: 2xx). 207/422 for batch decisions. */
  readonly okStatuses?: readonly number[];
}

export interface RawResult<T> {
  readonly status: number;
  readonly data: T;
  readonly headers: Headers;
}

export const createHttp = (opts: HttpOptions, credentials: RequestCredentials) => {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => globalThis.fetch(i, init));
  return async <T>(spec: RequestSpec): Promise<RawResult<T>> => {
    const body = spec.rawBody ?? (spec.body === undefined ? undefined : JSON.stringify(spec.body));
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...opts.headers,
      ...spec.headers,
    };
    const res = await doFetch(joinUrl(opts.baseUrl, spec.path), {
      method: spec.method,
      headers,
      credentials,
      ...(body !== undefined ? { body } : {}),
    });
    const text = await res.text();
    let data: unknown = null;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    const ok = spec.okStatuses ? spec.okStatuses.includes(res.status) : res.ok;
    if (!ok) {
      const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiClientError(
        res.status,
        err?.code ?? `HTTP_${res.status}`,
        err?.message ?? res.statusText,
        data,
      );
    }
    return { status: res.status, data: data as T, headers: res.headers };
  };
};
