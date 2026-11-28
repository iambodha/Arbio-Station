// TODO(connect): Myron
import { now } from '../../domain/clock';
import type { RequestsClient, StayRequest, StayRequestKind } from '../types';
import { latency, createStore } from './store';
import { SEEDS } from './seeds';
import { addHistory } from './history';
import { updateByReservation } from './deadline';
import { addNotification } from './notifications';

const store = createStore<StayRequest[]>('arbio.requests', () => structuredClone(SEEDS.requests));
const TITLES: Record<StayRequestKind, string> = {
  late_checkout: 'Late check-out', early_checkin: 'Early check-in', extend: 'Extend your stay', parking: 'Parking', item: 'Extra item',
  pet: 'Pet', luggage: 'Luggage storage', invoice: 'Invoice', change_booking: 'Change booking',
};

export const mockRequests: RequestsClient = {
  async list(reservationId) { await latency(); return store.get().filter(r => r.reservationId === reservationId); },
  async create(reservationId, kind, payload) {
    await latency();
    const rows = store.get();
    const r: StayRequest = { id: `req-${rows.length + 1}-${now().getTime()}`, reservationId, kind, title: TITLES[kind], status: 'requested', price: null,
      detail: `We received your request. We'll answer by ${updateByReservation(reservationId)}.`, payload, updatedAt: now().toISOString() };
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
    const next = { ...cur, status, updatedAt: now().toISOString() };
    store.set(rows.map(r => (r.id === requestId ? next : r)));
    addHistory(cur.reservationId, { type: 'decision', title: `${cur.title}: ${status.replace('_', ' ')}`, link: '/requests' });
    addNotification(cur.reservationId, { kind: 'stage', title: cur.title, body: `Status: ${status.replace('_', ' ')}. We'll update you by ${updateByReservation(cur.reservationId)} if anything changes.`, link: '/requests' });
    return next;
  },
};
