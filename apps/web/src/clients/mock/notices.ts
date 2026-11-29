// TODO(connect): Myron
import { now } from '../../domain/clock';
import type { NoticesClient } from '../types';
import { latency } from './store';
import { MOCK_RESERVATION_UNITS, SEEDS } from './seeds';

export const mockNotices: NoticesClient = {
  async listForReservation(reservationId) {
    await latency();
    const unitId = MOCK_RESERVATION_UNITS[reservationId];
    const t = now().getTime();
    return SEEDS.notices
      .filter(n => unitId && n.unitIds.includes(unitId))
      .map(n => n.notice)
      .filter(n => Date.parse(n.startsAt) <= t && (n.expectedEnd === null || Date.parse(n.expectedEnd) > t));
  },
};
