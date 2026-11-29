import type { GuestNotification, GuestRequest, GuestStay, GuestTickets } from '@arbio-station/api-client';
import { createContext, useContext } from 'react';
import type { Polled } from './api/poll';

export type StayContextValue = {
  stay: GuestStay;
  reservationId: string;
  /** GET /guest/tickets, polled every 10 s while visible (shared by Home, Issues and the nav dot). */
  tickets: Polled<GuestTickets>;
  /** GET /guest/notifications, polled every 30 s while visible. */
  notifications: Polled<{ notifications: GuestNotification[] }>;
  /** GET /guest/requests in the app's language, polled every 15 s while visible (Requests, Home, toast). */
  requests: Polled<{ requests: GuestRequest[] }>;
};
export const StayContext = createContext<StayContextValue | null>(null);

/** The current guest's stay. Provided by the Shell for every /s/:reservationId/* screen. */
export function useStay(): StayContextValue {
  const v = useContext(StayContext);
  if (!v) throw new Error('useStay() must be used inside the reservation Shell');
  return v;
}
