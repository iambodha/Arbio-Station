// TODO(connect): Myron
import { now } from '../../domain/clock';
import type { HistoryClient, HistoryEntry } from '../types';
import { latency, createStore } from './store';
import { SEEDS } from './seeds';

type Row = HistoryEntry & { reservationId: string };
const store = createStore<Row[]>('arbio.history', () => structuredClone(SEEDS.history));

export function addHistory(reservationId: string, e: Omit<HistoryEntry, 'id' | 'at'>): void {
  const rows = store.get();
  store.set([...rows, { ...e, reservationId, id: `h-${rows.length + 1}-${now().getTime()}`, at: now().toISOString() }]);
}

export const mockHistory: HistoryClient = {
  async list(reservationId) {
    await latency();
    return store.get().filter(r => r.reservationId === reservationId)
      .map(({ reservationId: _r, ...e }) => e).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  },
};
