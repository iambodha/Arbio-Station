import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import { fromLocal } from '../shared/time.js';

/**
 * HOW_WE_WORK §6: access help (a backup code) only inside the booking window: from the
 * arrival day (00:00 local time of the flat) until check-out.
 */
export const insideBookingWindow = (
  reservation: ReservationRecord,
  dataSource: ArbioDataSource,
  now: Date,
): boolean => {
  const tz = dataSource.resolveUnit(reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin';
  const opens = fromLocal(reservation.arrivalDate, '00:00', tz);
  const closes = dataSource.reservationTimes(reservation).checkOutAt;
  return opens.getTime() <= now.getTime() && now.getTime() < closes.getTime();
};
