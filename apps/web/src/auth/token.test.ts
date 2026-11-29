import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureToken, extractToken, forgetToken, listenForTokenHash, readToken, saveToken, TOKEN_KEY, type TokenWindow } from './token';

const VALID_A = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJyc3YtYWFhYWFhYWFhYWFhIn0.signature_aaaaaaaaaaaa';
const VALID_B = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJyc3YtYmJiYmJiYmJiYmJiIn0.signature_bbbbbbbbbbbb';

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function makeWindow(initialHref: string) {
  let url = new URL(initialHref);
  const listeners = new Map<string, Set<() => void>>();
  const replaceState = vi.fn((_state: unknown, _unused: string, nextUrl?: string | URL | null) => {
    if (nextUrl) url = new URL(String(nextUrl), url.origin);
  });
  const win: TokenWindow & { navigate(href: string): void; emitHashChange(): void } = {
    get location() {
      return {
        href: url.href,
        pathname: url.pathname,
        search: url.search,
        hash: url.hash,
      } as Location;
    },
    history: { state: null, replaceState } as unknown as History,
    addEventListener(type: string, cb: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb as () => void);
    },
    removeEventListener(type: string, cb: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(cb as () => void);
    },
    navigate(href: string) {
      url = new URL(href, url.origin);
    },
    emitHashChange() {
      for (const cb of listeners.get('hashchange') ?? []) cb();
    },
  };
  return { win, replaceState };
}

describe('guest auth token handling', () => {
  beforeEach(() => {
    forgetToken(makeStorage());
  });

  it('ignores empty or malformed #t= fragments without wiping an existing sessionStorage token', () => {
    const storage = makeStorage();
    saveToken(VALID_A, storage);
    const { win } = makeWindow('http://localhost:5174/s/rsv-aaaaaaaaaaaa#t=');
    expect(captureToken(win, storage)).toBe(VALID_A);
    expect(readToken(storage)).toBe(VALID_A);
    expect(win.location.hash).toBe('');

    win.navigate('http://localhost:5174/s/rsv-aaaaaaaaaaaa#t=short');
    expect(captureToken(win, storage)).toBe(VALID_A);
    expect(storage.getItem(TOKEN_KEY)).toBe(VALID_A);
  });

  it('does not let an empty #t= shadow a valid ?t= query token', () => {
    const res = extractToken(`http://localhost:5174/s/rsv-aaaaaaaaaaaa?t=${VALID_A}#t=`);
    expect(res.token).toBe(VALID_A);
    expect(res.cleanUrl).toBe('/s/rsv-aaaaaaaaaaaa');
  });

  it('updates auth via hashchange when pasting a new #t=<jwt> link and ignores #t= or #rules', () => {
    const storage = makeStorage();
    saveToken(VALID_A, storage);
    const { win } = makeWindow('http://localhost:5174/s/rsv-aaaaaaaaaaaa');
    const seen: string[] = [];
    const off = listenForTokenHash((tok) => seen.push(tok), win, storage);

    // Non-token hash (Guide section anchor) stays untouched
    win.navigate('http://localhost:5174/s/rsv-aaaaaaaaaaaa/guide#rules');
    win.emitHashChange();
    expect(seen).toEqual([]);
    expect(win.location.hash).toBe('#rules');
    expect(readToken(storage)).toBe(VALID_A);

    // Empty #t= cleans hash without wiping VALID_A
    win.navigate('http://localhost:5174/s/rsv-aaaaaaaaaaaa#t=');
    win.emitHashChange();
    expect(seen).toEqual([]);
    expect(win.location.hash).toBe('');
    expect(readToken(storage)).toBe(VALID_A);

    // Valid new #t=<jwt> updates storage, strips hash, and notifies listener
    win.navigate(`http://localhost:5174/s/rsv-bbbbbbbbbbbb#t=${VALID_B}`);
    win.emitHashChange();
    expect(seen).toEqual([VALID_B]);
    expect(readToken(storage)).toBe(VALID_B);
    expect(win.location.hash).toBe('');

    off();
  });
});
