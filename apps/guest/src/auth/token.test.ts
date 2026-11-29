import { ApiClientError } from '@arbio-station/api-client';
import { beforeEach, describe, expect, it } from 'vitest';
import { tokenFor } from '../test/fixtures';
import { getAuth, initAuth, problemOf, reportUnauthorized } from './session';
import { captureToken, extractToken, forgetToken, readToken, reservationOf, TOKEN_KEY } from './token';

const TOKEN = tokenFor('rsv-3eeb36b503f1');
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const fakeWindow = (href: string) => {
  const u = new URL(href);
  const replaced: string[] = [];
  return {
    location: { href, pathname: u.pathname, search: u.search, hash: u.hash } as Location,
    history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) } as unknown as History,
    replaced,
  };
};

beforeEach(() => forgetToken());

describe('guest link token', () => {
  it('reads #t= from the fragment and strips it, keeping other fragment parts', () => {
    expect(extractToken(`http://x/s/rsv-1#t=${TOKEN}`)).toEqual({ token: TOKEN, cleanUrl: '/s/rsv-1' });
    expect(extractToken(`http://x/s/rsv-1/issues#t=${TOKEN}&a=b`)).toEqual({ token: TOKEN, cleanUrl: '/s/rsv-1/issues#a=b' });
  });

  it('accepts the legacy ?t= once and strips it too', () => {
    expect(extractToken(`http://x/s/rsv-1?t=${TOKEN}&x=1`)).toEqual({ token: TOKEN, cleanUrl: '/s/rsv-1?x=1' });
  });

  it('ignores junk tokens but still strips them from the URL', () => {
    expect(extractToken('http://x/s/rsv-1#t=short')).toEqual({ token: null, cleanUrl: '/s/rsv-1' });
    expect(extractToken('http://x/s/rsv-1#t=<script>alert(1)</script>xxxxxxxxxxxxxxx').token).toBeNull();
  });

  it('captureToken stores the token for this tab and rewrites the URL without it', () => {
    const s = mem();
    const w = fakeWindow(`http://x/s/rsv-3eeb36b503f1#t=${TOKEN}`);
    expect(captureToken(w, s)).toBe(TOKEN);
    expect(s.m.get(TOKEN_KEY)).toBe(TOKEN);
    expect(w.replaced).toEqual(['/s/rsv-3eeb36b503f1']);
    expect(w.replaced.join()).not.toContain(TOKEN);
  });

  it('a later visit without a token uses the stored one and leaves the URL alone', () => {
    const s = mem();
    s.setItem(TOKEN_KEY, TOKEN);
    const w = fakeWindow('http://x/s/rsv-3eeb36b503f1/issues');
    expect(captureToken(w, s)).toBe(TOKEN);
    expect(w.replaced).toEqual([]);
    expect(readToken(s)).toBe(TOKEN);
  });

  it('the reservation comes from the token (JWT sub)', () => {
    expect(reservationOf(TOKEN)).toBe('rsv-3eeb36b503f1');
    expect(reservationOf('not-a-jwt-at-all-xxxxxxxxxxxxxxxx')).toBeNull();
  });
});

describe('auth state on 401', () => {
  it('maps API codes to a reason and forgets the token', () => {
    initAuth(TOKEN);
    expect(getAuth()).toEqual({ token: TOKEN, problem: null });
    reportUnauthorized(new ApiClientError(401, 'GUEST_TOKEN_EXPIRED', 'Guest link expired'));
    expect(getAuth()).toEqual({ token: null, problem: 'expired' });
  });

  it('revoked and invalid', () => {
    expect(problemOf(new ApiClientError(401, 'TOKEN_REVOKED', 'x'))).toBe('revoked');
    expect(problemOf(new ApiClientError(401, 'GUEST_TOKEN_INVALID', 'Guest link revoked'))).toBe('revoked');
    expect(problemOf(new ApiClientError(401, 'GUEST_TOKEN_INVALID', 'Invalid guest token'))).toBe('invalid');
  });

  it('other errors do not end access', () => {
    initAuth(TOKEN);
    reportUnauthorized(new ApiClientError(503, 'UPSTREAM_UNAVAILABLE', 'down'));
    reportUnauthorized(new Error('network'));
    expect(getAuth().token).toBe(TOKEN);
  });
});
