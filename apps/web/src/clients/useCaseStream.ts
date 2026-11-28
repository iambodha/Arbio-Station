import { useCallback, useEffect, useState } from 'react';
import { clients } from './index';
import type { GuestCaseView } from './types';

/** Polls every 5 s; hides the transport so it can become SSE/WebSocket later. */
export function useCaseStream(reservationId: string) {
  const [cases, setCases] = useState<GuestCaseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick(t => t + 1), []);

  useEffect(() => {
    let live = true;
    const load = () => clients.tickets.listCases(reservationId).then(
      c => { if (live) { setCases(c); setError(null); setLoading(false); } },
      (e: unknown) => { if (live) { setError(e instanceof Error ? e : new Error(String(e))); setLoading(false); } },
    );
    void load();
    const id = setInterval(() => void load(), 5000);
    return () => { live = false; clearInterval(id); };
  }, [reservationId, tick]);

  return { cases, loading, error, refresh };
}
