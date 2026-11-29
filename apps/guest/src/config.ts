/**
 * Where the guest app finds its two servers. One origin by default (docs/product/ARCHITECTURE.md §3):
 * the API at /api and the voice server at /voice. VITE_API_URL / VITE_VOICE_URL override them.
 */
const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

const trim = (u: string) => u.replace(/\/+$/, '');

export const API_URL: string = trim(env.VITE_API_URL || '/api');
export const VOICE_URL: string = trim(env.VITE_VOICE_URL || '/voice');

/** Absolute http(s) URL for a path under a base that may be relative ("/api") or absolute. */
export function httpUrl(base: string, path: string, origin = globalThis.location?.origin ?? 'http://localhost'): string {
  return new URL(`${trim(base)}${path.startsWith('/') ? path : `/${path}`}`, origin).href;
}

/** ws(s) URL for a path under a base, matching the page's (or the base's) scheme. */
export function wsUrl(base: string, path: string, origin = globalThis.location?.origin ?? 'http://localhost'): string {
  const u = new URL(httpUrl(base, path, origin));
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.href;
}
