import { ApiClientError, createStaffClient, type FetchLike, type StaffClient } from '@arbio-station/api-client';
import { API_URL } from './config';

type Listener = () => void;
const unauthorized = new Set<Listener>();

/** Called when any staff request (or the stream) answers 401: the session is gone. */
export function onUnauthorized(fn: Listener): () => void {
  unauthorized.add(fn);
  return () => unauthorized.delete(fn);
}
export function reportUnauthorized(): void {
  for (const fn of [...unauthorized]) fn();
}

/** Sign-in steps answer 401 for a wrong password or code; that is not a lost session. */
const AUTH_STEP = /\/auth\/(sign-in|two-factor)\//;
const ENROLMENT = /\/enrollment\//;

/** Wraps fetch so a 401 from the API signs the operator out everywhere at once. */
export const sessionAwareFetch = (inner: FetchLike): FetchLike => async (input, init) => {
  const res = await inner(input, init);
  if (res.status === 401 && !AUTH_STEP.test(input) && !ENROLMENT.test(input)) reportUnauthorized();
  return res;
};

export const makeStaffClient = (fetchImpl: FetchLike = (i, init) => globalThis.fetch(i, init)): StaffClient =>
  createStaffClient({ baseUrl: API_URL, fetch: sessionAwareFetch(fetchImpl) });

let current: StaffClient = makeStaffClient();

/** The app's staff client. Tests swap it with `setStaffClient`. */
export const staff = (): StaffClient => current;
export const setStaffClient = (c: StaffClient): void => {
  current = c;
};

export const errorCode = (e: unknown): string | null => (e instanceof ApiClientError ? e.code : null);
export const errorStatus = (e: unknown): number | null => (e instanceof ApiClientError ? e.status : null);

/** The `issues` of an API error body (close blockers, validation problems). */
export function errorIssues(e: unknown): string[] {
  if (!(e instanceof ApiClientError)) return [];
  const issues = (e.body as { error?: { issues?: unknown } } | null)?.error?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.map((i) => {
    if (typeof i === 'string') return i;
    if (i && typeof i === 'object') {
      const o = i as Record<string, unknown>;
      const text = o.message ?? o.reason ?? o.text ?? o.label;
      if (typeof text === 'string') return text;
      if (typeof o.code === 'string') return o.code;
    }
    return JSON.stringify(i);
  });
}

export const isLead = (roles: readonly string[] | undefined): boolean => !!roles?.includes('lead');

/** A fresh idempotency key. */
export const newRequestId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
