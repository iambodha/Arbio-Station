import { createContext, useContext } from 'react';
import type { GuestStayView } from './domain/types';

export type StayContextValue = { stay: GuestStayView; reservationId: string };
export const StayContext = createContext<StayContextValue | null>(null);

/** The current guest's stay. Provided by the Shell for every /s/:reservationId/* screen. */
export function useStay(): StayContextValue {
  const v = useContext(StayContext);
  if (!v) throw new Error('useStay() must be used inside the reservation Shell');
  return v;
}
