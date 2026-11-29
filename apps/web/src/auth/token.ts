/**
 * The guest link: `/s/<reservationId>#t=<token>`. The token sits in the fragment so it never
 * reaches server logs or referrers. We take it out of the URL at once, keep it in sessionStorage
 * for this tab, and never log it. Staff-issued links use the legacy `?t=` form: accepted too.
 * (Ported from Myron's apps/guest/src/auth/token.ts.)
 */

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type TokenWindow = Pick<Window, 'location' | 'history'> & Partial<Pick<Window, 'addEventListener' | 'removeEventListener'>>;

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

/**
 * Takes `t` out of the fragment (`#t=…`, also `#…&t=…`) or the legacy query (`?t=…`).
 * Empty or malformed `#t=` fragments are stripped without shadowing a valid token or wiping storage.
 */
export function extractToken(href: string): { token: string | null; cleanUrl: string } {
  const url = new URL(href);
  let token: string | null = null;
  const rawHash = url.hash.replace(/^#/, '');
  if (/(?:^|&)t=/.test(rawHash) || rawHash === 't') {
    const hash = new URLSearchParams(rawHash);
    if (hash.has('t')) {
      const candidate = hash.get('t');
      if (candidate && TOKEN_SHAPE.test(candidate)) token = candidate;
      hash.delete('t');
      const rest = hash.toString();
      url.hash = rest ? `#${rest}` : '';
    }
  }
  if (url.searchParams.has('t')) {
    const candidate = url.searchParams.get('t');
    if (!token && candidate && TOKEN_SHAPE.test(candidate)) token = candidate;
    url.searchParams.delete('t');
  }
  return { token, cleanUrl: `${url.pathname}${url.search}${url.hash}` };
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
  if (!TOKEN_SHAPE.test(token)) return;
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
 * Runs at start-up (and on hash navigation): stores a valid token from the link and replaces the
 * URL with one without it. Empty/malformed `#t=` never overwrites an existing stored token.
 */
export function captureToken(
  win: TokenWindow | undefined = typeof window === 'undefined' ? undefined : window,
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

/**
 * Listens for `hashchange` so pasting a new `/s/:id#t=<jwt>` link into an already-open tab
 * captures the token, strips the fragment and notifies auth state without wiping valid tokens on `#t=`.
 */
export function listenForTokenHash(
  onToken: (token: string) => void,
  win: TokenWindow | undefined = typeof window === 'undefined' ? undefined : window,
  storage: KV | null = session(),
): () => void {
  if (!win?.addEventListener || !win.removeEventListener) return () => undefined;
  const handle = () => {
    const { token, cleanUrl } = extractToken(win.location.href);
    const current = `${win.location.pathname}${win.location.search}${win.location.hash}`;
    if (cleanUrl !== current) win.history.replaceState(win.history.state, '', cleanUrl);
    if (token) {
      saveToken(token, storage);
      memory = token;
      onToken(token);
    }
  };
  win.addEventListener('hashchange', handle);
  return () => win.removeEventListener?.('hashchange', handle);
}
