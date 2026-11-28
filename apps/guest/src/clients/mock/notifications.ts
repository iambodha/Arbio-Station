// TODO(connect): Web Push later
import { now } from '../../domain/clock';
import type { AppNotification, NotificationClient } from '../types';
import { latency, createStore } from './store';
import { SEEDS } from './seeds';

type Row = AppNotification & { reservationId: string };
const store = createStore<Row[]>('arbio.notifications', () => structuredClone(SEEDS.notifications));
const subs = new Set<() => void>();
export const emitNotifications = () => subs.forEach(cb => cb());
const emit = emitNotifications;

export function addNotification(reservationId: string, n: Omit<AppNotification, 'id' | 'at' | 'read'>): void {
  const rows = store.get();
  store.set([...rows, { ...n, reservationId, id: `n-${rows.length + 1}-${now().getTime()}`, at: now().toISOString(), read: false }]);
  emit();
}

export const mockNotifications: NotificationClient = {
  async list(reservationId) {
    await latency();
    return store.get().filter(r => r.reservationId === reservationId)
      .map(({ reservationId: _r, ...n }) => n).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  },
  async markRead(id) {
    await latency();
    store.set(store.get().map(n => (n.id === id ? { ...n, read: true } : n)));
    emit();
  },
  subscribe(cb) { subs.add(cb); return () => void subs.delete(cb); },
};
