/** Guest token from the guest link (D5): `/s/<reservationId>#t=<token>` → sessionStorage, stripped from the URL. */

import { getAuth } from '../../auth/session';
import { reservationOf } from '../../auth/token';

type KV = Pick<Storage, 'getItem' | 'setItem'>;
export const tokenKey = (reservationId: string) => `arbio.guestToken.${reservationId}`;

const session = (): KV | null => {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
};

/**
 * Reads `t` from the `#` fragment of a `/s/:reservationId` URL, stores it and returns the URL without it
 * (null when there was nothing to capture).
 */
export function captureGuestToken(href: string, storage: KV | null = session()): string | null {
  const url = new URL(href);
  const m = /^\/s\/([^/]+)/.exec(url.pathname);
  const hashParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
  const token = hashParams.get('t')?.trim() ?? '';
  if (!m || !token) return null;
  const rid = decodeURIComponent(m[1]!);
  try { storage?.setItem(tokenKey(rid), token); } catch { /* storage blocked: the token is lost on reload */ }
  hashParams.delete('t');
  const rest = hashParams.toString();
  url.hash = rest ? `#${rest}` : '';
  return `${url.pathname}${url.search}${url.hash}`;
}

export function getGuestToken(reservationId: string, storage: KV | null = session()): string | null {
  try {
    const stored = storage?.getItem(tokenKey(reservationId));
    if (stored) return stored;
  } catch { /* storage blocked */ }
  const authToken = getAuth().token;
  return authToken && reservationOf(authToken) === reservationId ? authToken : null;
}

/** Run once at start-up, before the router reads the URL. */
export function captureGuestTokenFromLocation(): void {
  if (typeof window === 'undefined') return;
  const clean = captureGuestToken(window.location.href);
  if (clean !== null) window.history.replaceState(window.history.state, '', clean);
}
