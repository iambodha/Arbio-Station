import { useSyncExternalStore } from 'react';
import { forgetToken, listenForTokenHash } from './token';

/**
 * Whether this tab may talk to the API as a guest. `problem` explains a missing token:
 * - missing: no link was opened in this tab
 * - expired / revoked / invalid: the API refused the token (401)
 * (Ported from Myron's apps/guest/src/auth/session.ts; 401 mapping uses /v1 problem types.)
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

/**
 * Why a 401 ended access. The API answers `guest_token_expired` or `guest_token_invalid`; a revoked
 * link is `guest_token_invalid` with a "revoked" detail (apps/api auth/guest-token.ts).
 */
export function problemOf(err: { readonly type: string; readonly detail?: string | undefined }): AuthProblem {
  if (err.type === 'guest_token_expired') return 'expired';
  if (/revoked/i.test(err.detail ?? '')) return 'revoked';
  return 'invalid';
}

/** A 401 from the API ends guest access in this tab: forget the token and say why. */
export function endAccess(problem: AuthProblem): void {
  if (!state.token) return;
  forgetToken();
  set({ token: null, problem });
}

export function subscribeAuth(cb: () => void): () => void {
  subs.add(cb);
  return () => void subs.delete(cb);
}

export function useAuth(): AuthState {
  return useSyncExternalStore(subscribeAuth, getAuth, getAuth);
}

// Keep auth updated when a guest pastes a new `#t=<jwt>` link into the same tab.
listenForTokenHash((token) => initAuth(token));
