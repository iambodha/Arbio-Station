/** Guest token from the guest link (D5): `/s/<reservationId>?t=<token>` → sessionStorage, stripped from the URL. */

type KV = Pick<Storage, 'getItem' | 'setItem'>;
export const tokenKey = (reservationId: string) => `arbio.guestToken.${reservationId}`;

const session = (): KV | null => {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
};

/**
 * Reads `t` from a `/s/:reservationId` URL, stores it and returns the URL without it
 * (null when there was nothing to capture).
 */
export function captureGuestToken(href: string, storage: KV | null = session()): string | null {
  const url = new URL(href);
  const m = /^\/s\/([^/]+)/.exec(url.pathname);
  const token = url.searchParams.get('t');
  if (!m || !token) return null;
  const rid = decodeURIComponent(m[1]!);
  try { storage?.setItem(tokenKey(rid), token); } catch { /* storage blocked: the token is lost on reload */ }
  url.searchParams.delete('t');
  return `${url.pathname}${url.search}${url.hash}`;
}

export function getGuestToken(reservationId: string, storage: KV | null = session()): string | null {
  try { return storage?.getItem(tokenKey(reservationId)) ?? null; } catch { return null; }
}

/** Run once at start-up, before the router reads the URL. */
export function captureGuestTokenFromLocation(): void {
  if (typeof window === 'undefined') return;
  const clean = captureGuestToken(window.location.href);
  if (clean !== null) window.history.replaceState(window.history.state, '', clean);
}
