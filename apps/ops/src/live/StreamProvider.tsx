import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { StreamNotice } from '@arbio-station/api-client';
import type { StreamHub, StreamState } from './stream';

const Ctx = createContext<StreamHub | null>(null);

/** Starts the app's single stream while mounted (inside the signed-in frame). */
export function StreamProvider({ hub, children }: { hub: StreamHub; children: ReactNode }) {
  useEffect(() => {
    hub.start();
    return () => hub.stop();
  }, [hub]);
  return <Ctx.Provider value={hub}>{children}</Ctx.Provider>;
}

export function useStreamState(): StreamState {
  const hub = useContext(Ctx);
  const [s, setS] = useState<StreamState>(() => hub?.state() ?? 'offline');
  useEffect(() => {
    if (!hub) return;
    setS(hub.state());
    return hub.onState(setS);
  }, [hub]);
  return s;
}

/**
 * Collects notices for `delayMs` and hands them over in one batch (a burst of events from one
 * command becomes one refetch). `onReset` runs when the server could not replay a gap.
 */
export function useNotices(onBatch: (notices: StreamNotice[]) => void, onReset: () => void, delayMs = 250): void {
  const hub = useContext(Ctx);
  const batch = useRef(onBatch);
  const reset = useRef(onReset);
  batch.current = onBatch;
  reset.current = onReset;
  useEffect(() => {
    if (!hub) return;
    let pending: StreamNotice[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offN = hub.onNotice((n) => {
      pending.push(n);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const items = pending;
        pending = [];
        batch.current(items);
      }, delayMs);
    });
    const offR = hub.onReset(() => {
      pending = [];
      clearTimeout(timer);
      reset.current();
    });
    return () => {
      clearTimeout(timer);
      offN();
      offR();
    };
  }, [hub, delayMs]);
}
