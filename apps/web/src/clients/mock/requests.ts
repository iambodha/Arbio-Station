// TODO(connect): Myron
import { now } from '../../domain/clock';
import type { RequestsClient, StayRequest, StayRequestKind } from '../types';
import { latency, createStore } from './store';
import { MOCK_RESERVATION_UNITS, MOCK_UNITS, SEEDS } from './seeds';
import { addHistory } from './history';
import { updateByReservation } from './deadline';
import { addNotification } from './notifications';

const store = createStore<StayRequest[]>('arbio.requests', () => structuredClone(SEEDS.requests));
const TITLES: Record<StayRequestKind, string> = {
  late_checkout: 'Late check-out', early_checkin: 'Early check-in', extend: 'Extend your stay', parking: 'Parking', item: 'Extra item',
  pet: 'Pet', luggage: 'Luggage storage', invoice: 'Invoice', change_booking: 'Change booking',
};

// Late check-out / early check-in are Arbio page prices; parking is invented. Always proposed until paid.
const PRICES: Partial<Record<StayRequestKind, number>> = { late_checkout: 30, early_checkin: 30, parking: 18 };
const HOLD_HOURS = 24;
export const ALTERNATIVE = 'Hofgarten Top 12';

/** The demo "staff answer", given straight away. TODO(connect): Myron's service answers for real. */
function answer(reservationId: string, kind: StayRequestKind, payload: Record<string, unknown>): Pick<StayRequest, 'status' | 'payload'> {
  switch (kind) {
    case 'late_checkout': case 'early_checkin': return { status: 'available', payload };
    case 'parking': return { status: 'awaiting_payment', payload: { ...payload, holdUntil: new Date(now().getTime() + HOLD_HOURS * 3_600_000).toISOString() } };
    case 'extend': return reservationId === 'rsv-42e3c5922f83' && payload.to === '2026-12-07'
      ? { status: 'unavailable', payload: { ...payload, alternative: ALTERNATIVE } } : { status: 'available', payload };
    case 'pet': {
      const unitId = MOCK_RESERVATION_UNITS[reservationId];
      return { status: unitId && MOCK_UNITS[unitId]?.unitName.startsWith('Lindenhof') ? 'declined' : 'available', payload };
    }
    default: return { status: 'requested', payload };
  }
}

export const mockRequests: RequestsClient = {
  async list(reservationId) { await latency(); return store.get().filter(r => r.reservationId === reservationId); },
  async create(reservationId, kind, payload) {
    await latency();
    const rows = store.get();
    const amount = PRICES[kind];
    const r: StayRequest = { id: `req-${rows.length + 1}-${now().getTime()}`, reservationId, kind, title: TITLES[kind],
      price: amount === undefined ? null : { amount, currency: 'EUR', proposed: true },
      detail: `We received your request. We'll answer by ${updateByReservation(reservationId)}.`, updatedAt: now().toISOString(),
      ...answer(reservationId, kind, payload) };
    store.set([...rows, r]);
    addHistory(reservationId, { type: 'request', title: r.title, link: '/requests' });
    return r;
  },
  async respond(requestId, response) {
    await latency();
    const rows = store.get();
    const cur = rows.find(r => r.id === requestId);
    if (!cur) throw new Error(`request not found: ${requestId}`);
    const status: StayRequest['status'] = response === 'decline' ? 'declined'
      : response === 'pay' || !cur.price ? 'confirmed' : 'awaiting_payment';
    if (cur.status === status) return cur; // idempotent
    const price = cur.price && status === 'confirmed' ? { ...cur.price, proposed: false } : cur.price;
    const next = { ...cur, status, price, updatedAt: now().toISOString() };
    store.set(rows.map(r => (r.id === requestId ? next : r)));
    addHistory(cur.reservationId, { type: 'decision', title: `${cur.title}: ${status.replace('_', ' ')}`, link: '/requests' });
    addNotification(cur.reservationId, { kind: 'stage', title: cur.title, body: `Status: ${status.replace('_', ' ')}. We'll update you by ${updateByReservation(cur.reservationId)} if anything changes.`, link: '/requests' });
    return next;
  },
};
