/**
 * One origin (docs/product/ARCHITECTURE.md §3): the API is at `/api`, the voice server at `/voice`.
 * `VITE_API_URL` / `VITE_VOICE_URL` override them (for example when the API runs elsewhere).
 */
const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

const trim = (s: string) => s.replace(/\/+$/, '');

export const API_URL: string = trim(env.VITE_API_URL || '/api');
export const VOICE_URL: string = trim(env.VITE_VOICE_URL || '/voice');

/** Absolute URL for a path the API returned (attachment and recording URLs are API-relative). */
export const apiUrl = (path: string): string => {
  if (/^https?:\/\//i.test(path)) return path;
  if (path.startsWith(`${API_URL}/`)) return path;
  return `${API_URL}${path.startsWith('/') ? path : `/${path}`}`;
};

/** ws(s):// URL of a voice-server path, resolved against the page when VOICE_URL is relative. */
export const voiceSocketUrl = (path: string, base: string = typeof location === 'undefined' ? 'http://localhost/' : location.href): string => {
  const url = new URL(`${VOICE_URL}${path}`, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
};
