import { ApiClientError } from '@arbio-station/api-client';
import { useSyncExternalStore } from 'react';
import { forgetToken } from './token';

/**
 * Whether this tab may talk to the API as a guest. `problem` explains a missing token:
 * - missing: no link was opened in this tab
 * - expired / revoked / invalid: the API refused the token (401)
 */
export type AuthProblem = 'missing' | 'expired' | 'revoked' | 'invalid';
export interface AuthState {
  readonly token: string | null;
  readonly problem: AuthProblem | null;
}

let state: AuthState = { token: null, problem: 'missing' };
const subs = new Set<() => void>();
const set = (next: AuthState) => {
  state = next;
  for (const cb of subs) cb();
};

export const getAuth = (): AuthState => state;

/** Called once at start-up with the token from the link or from this tab's storage. */
export function initAuth(token: string | null): void {
  set(token ? { token, problem: null } : { token: null, problem: 'missing' });
}

/** The API's 401 code → why the guest lost access. */
export function problemOf(err: ApiClientError): AuthProblem {
  const code = err.code.toUpperCase();
  if (code.includes('EXPIRED')) return 'expired';
  if (code.includes('REVOKED') || /revoked/i.test(err.message)) return 'revoked';
  return 'invalid';
}

/** A 401 from the API ends guest access in this tab: forget the token and say why. */
export function reportUnauthorized(err: unknown): void {
  if (!(err instanceof ApiClientError) || err.status !== 401 || !state.token) return;
  forgetToken();
  set({ token: null, problem: problemOf(err) });
}

const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};

export function useAuth(): AuthState {
  return useSyncExternalStore(subscribe, getAuth, getAuth);
}
