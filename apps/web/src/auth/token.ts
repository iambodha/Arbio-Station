/**
 * The guest link: `/s/<reservationId>#t=<token>`. The token sits in the fragment so it never
 * reaches server logs or referrers. We take it out of the URL at once, keep it in sessionStorage
 * for this tab, and never log it. Staff-issued links use the legacy `?t=` form: accepted too.
 * (Ported from Myron's apps/guest/src/auth/token.ts.)
 */

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const TOKEN_KEY = 'arbio.guestToken';
/** Same shape the API accepts as a guest bearer (apps/api guestBearerOf). */
const TOKEN_SHAPE = /^[A-Za-z0-9._-]{20,4096}$/;
/** Fallback when sessionStorage is blocked (private mode on some browsers). */
let memory: string | null = null;

const session = (): KV | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

/** Takes `t` out of the fragment (`#t=…`, also `#…&t=…`) or the legacy query (`?t=…`). */
export function extractToken(href: string): { token: string | null; cleanUrl: string } {
  const url = new URL(href);
  let token: string | null = null;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  if (hash.has('t')) {
    token = hash.get('t');
    hash.delete('t');
    const rest = hash.toString();
    url.hash = rest ? `#${rest}` : '';
  }
  if (url.searchParams.has('t')) {
    token ??= url.searchParams.get('t');
    url.searchParams.delete('t');
  }
  return { token: token && TOKEN_SHAPE.test(token) ? token : null, cleanUrl: `${url.pathname}${url.search}${url.hash}` };
}

/** The reservation a token is for (JWT `sub`). Not a security check: the API verifies the token. */
export function reservationOf(token: string): string | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === 'string' && sub !== '' ? sub : null;
  } catch {
    return null;
  }
}

export function readToken(storage: KV | null = session()): string | null {
  try {
    const t = storage?.getItem(TOKEN_KEY) ?? null;
    return t && TOKEN_SHAPE.test(t) ? t : null;
  } catch {
    return null;
  }
}

export function saveToken(token: string, storage: KV | null = session()): void {
  try {
    storage?.setItem(TOKEN_KEY, token);
  } catch {
    /* storage blocked: the token lives in memory for this page only */
  }
}

export function forgetToken(storage: KV | null = session()): void {
  memory = null;
  try {
    storage?.removeItem(TOKEN_KEY);
  } catch {
    /* nothing stored */
  }
}

/**
 * Runs once at start-up, before the router reads the URL: stores a token from the link and
 * replaces the URL with one without it. Returns the token in use (new or stored), if any.
 */
export function captureToken(
  win: Pick<Window, 'location' | 'history'> | undefined = typeof window === 'undefined' ? undefined : window,
  storage: KV | null = session(),
): string | null {
  if (!win) return readToken(storage) ?? memory;
  const { token, cleanUrl } = extractToken(win.location.href);
  const current = `${win.location.pathname}${win.location.search}${win.location.hash}`;
  if (cleanUrl !== current) win.history.replaceState(win.history.state, '', cleanUrl);
  if (token) {
    saveToken(token, storage);
    memory = token;
    return token;
  }
  return readToken(storage) ?? memory;
}
