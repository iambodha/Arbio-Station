import { ApiClientError, createGuestClient, type GuestClient, joinUrl } from '@arbio-station/api-client';
import { getAuth, reportUnauthorized } from '../auth/session';
import { API_URL } from '../config';

let cached: { token: string; client: GuestClient } | null = null;

/** Every call goes through here: a 401 ends guest access in this tab (see auth/session.ts). */
function guarded(client: GuestClient): GuestClient {
  const out: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(client)) {
    out[name] = async (...args: unknown[]) => {
      try {
        return await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
      } catch (e) {
        reportUnauthorized(e);
        throw e;
      }
    };
  }
  return out as GuestClient;
}

/** The guest API client for this tab's token. Throws when there is none (the Shell guards this). */
export function guestApi(): GuestClient {
  const token = getAuth().token;
  if (!token) throw new ApiClientError(401, 'GUEST_TOKEN_MISSING', 'No guest link in this tab');
  if (cached?.token !== token) cached = { token, client: guarded(createGuestClient({ baseUrl: API_URL, token })) };
  return cached.client;
}

/** Attachment URLs are relative to the API and need the guest token, so images are fetched, not linked. */
export async function fetchAttachment(url: string, signal?: AbortSignal): Promise<Blob> {
  const token = getAuth().token;
  if (!token) throw new ApiClientError(401, 'GUEST_TOKEN_MISSING', 'No guest link in this tab');
  const href = /^https?:\/\//.test(url) ? url : joinUrl(API_URL, url);
  const res = await fetch(href, { headers: { authorization: `Bearer ${token}` }, credentials: 'omit', ...(signal ? { signal } : {}) });
  if (!res.ok) {
    const err = new ApiClientError(res.status, `HTTP_${res.status}`, res.statusText);
    reportUnauthorized(err);
    throw err;
  }
  return res.blob();
}

/** Client idempotency key matching the API's /^[A-Za-z0-9_-]{8,64}$/. */
export const newIntentId = (): string =>
  `web-${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
