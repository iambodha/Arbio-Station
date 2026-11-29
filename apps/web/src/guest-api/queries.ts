import { useCallback } from 'react';
import { getAuth, subscribeAuth } from '../auth/session';
import { type Query, QueryCache, useQuery } from './cache';
import {
  type GuestCase,
  type GuestCaseDetail,
  type GuestNotification,
  type GuestRequest,
  type GuestStay,
  getCase,
  getStay,
  listCases,
  listNotifications,
  listRequests,
} from './guest';

/** The guest portal's single cache. Every screen reads guest resources through the hooks below. */
export const guestCache = new QueryCache();

export const KEYS = {
  stay: 'stay',
  cases: 'cases',
  case: (caseId: string) => `case:${caseId}`,
  /** Prefix of every case detail key, for invalidate(). */
  anyCase: 'case',
  requests: 'requests',
  notifications: 'notifications',
} as const;

/** Poll intervals while visible (hidden tabs back off to minutes). */
export const POLL_MS = { stay: 60_000, cases: 10_000, case: 10_000, requests: 30_000, notifications: 30_000 } as const;

// A different guest token (new link, or access ended) must never see the previous guest's data.
let lastToken = getAuth().token;
subscribeAuth(() => {
  const token = getAuth().token;
  if (token === lastToken) return;
  lastToken = token;
  guestCache.clear();
});

export const useStayQuery = (): Query<GuestStay> => useQuery(guestCache, KEYS.stay, getStay, POLL_MS.stay);
export const useCasesQuery = (): Query<GuestCase[]> => useQuery(guestCache, KEYS.cases, listCases, POLL_MS.cases);
export const useRequestsQuery = (): Query<GuestRequest[]> => useQuery(guestCache, KEYS.requests, listRequests, POLL_MS.requests);
export const useNotificationsQuery = (): Query<GuestNotification[]> =>
  useQuery(guestCache, KEYS.notifications, listNotifications, POLL_MS.notifications);

/** Exactly `caseId`. Its own key, so a 404 for one id can never show another case. */
export function useCaseQuery(caseId: string): Query<GuestCaseDetail> {
  const fetcher = useCallback((signal: AbortSignal) => getCase(caseId, signal), [caseId]);
  return useQuery(guestCache, caseId ? KEYS.case(caseId) : null, fetcher, POLL_MS.case);
}

/** After a case command: the list and every case detail on screen reload. */
export const invalidateCases = (): Promise<void> =>
  Promise.all([guestCache.invalidate(KEYS.cases), guestCache.invalidate(KEYS.anyCase)]).then(() => undefined);
