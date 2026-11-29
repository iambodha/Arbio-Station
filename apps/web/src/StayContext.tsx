import type { GuestStay } from '@arbio-station/contracts';
import { createContext, useContext } from 'react';

export type StayContextValue = {
  /** GET /v1/guest/stay (from the shared cache, polled by the Shell). */
  stay: GuestStay;
  /** The reservation the token is for (= stay.reservationId). */
  reservationId: string;
  /** `/s/<reservationId>`: prefix for in-stay links. */
  base: string;
};
export const StayContext = createContext<StayContextValue | null>(null);

/** The current guest's stay. Provided by the Shell for every /s/:reservationId/* screen. */
export function useStay(): StayContextValue {
  const v = useContext(StayContext);
  if (!v) throw new Error('useStay() must be used inside the reservation Shell');
  return v;
}

/** Same, but null outside a stay (shared components used on full-page states too). */
export const useOptionalStay = (): StayContextValue | null => useContext(StayContext);
