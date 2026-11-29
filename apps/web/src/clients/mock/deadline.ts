import { now } from '../../domain/clock';
import { MOCK_RESERVATION_UNITS, MOCK_UNITS } from './seeds';

/** "HH:mm" about 1.5-2 h from now (rounded up to :00/:30) in the unit's zone: the time we promise the next update by. */
export function updateBy(unitId?: string): string {
  const zone = (unitId && MOCK_UNITS[unitId]?.timeZone) || 'Europe/Berlin';
  const slot = 30 * 60_000;
  const t = Math.ceil((now().getTime() + 90 * 60_000) / slot) * slot;
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
}
export const updateByReservation = (reservationId: string) => updateBy(MOCK_RESERVATION_UNITS[reservationId]);
