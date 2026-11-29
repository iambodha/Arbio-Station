import { useCallback, useEffect, useRef, useState } from 'react';

export interface PollerOptions<T> {
  load(): Promise<T>;
  onData(data: T): void;
  onError(error: unknown): void;
  /** While the page is visible. Default 10 s. */
  intervalMs?: number;
  /** First interval while hidden, doubled each time up to `maxHiddenMs`. Default 60 s. */
  hiddenIntervalMs?: number;
  maxHiddenMs?: number;
  /** After failures the visible interval doubles up to this. Default 60 s. */
  maxErrorMs?: number;
  isHidden?(): boolean;
}

/**
 * Polls `load` every `intervalMs` while the page is visible and backs off while it is hidden or
 * failing. `wake()` (page visible again, back online) loads at once and resets the backoff.
 */
export function createPoller<T>(o: PollerOptions<T>) {
  const interval = o.intervalMs ?? 10_000;
  const hiddenBase = o.hiddenIntervalMs ?? 60_000;
  const maxHidden = o.maxHiddenMs ?? 300_000;
  const maxError = o.maxErrorMs ?? 60_000;
  const hidden = o.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let hiddenRounds = 0;
  let running = false;
  let inFlight: Promise<void> | null = null;
  let generation = 0;

  const nextDelay = () => {
    if (hidden()) return Math.min(maxHidden, hiddenBase * 2 ** hiddenRounds++);
    hiddenRounds = 0;
    return failures === 0 ? interval : Math.min(maxError, interval * 2 ** failures);
  };
  const schedule = () => {
    if (!running) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick(), nextDelay());
  };
  const tick = (): Promise<void> => {
    if (inFlight) return inFlight;
    const gen = generation;
    inFlight = o.load().then(
      (d) => {
        if (gen !== generation) return;
        failures = 0;
        o.onData(d);
      },
      (e: unknown) => {
        if (gen !== generation) return;
        failures += 1;
        o.onError(e);
      },
    ).finally(() => {
      inFlight = null;
      if (gen === generation) schedule();
    });
    return inFlight;
  };

  return {
    start(): Promise<void> {
      running = true;
      return tick();
    },
    stop(): void {
      running = false;
      generation += 1;
      inFlight = null;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    /** Load now (a user action or the page became visible). */
    wake(): Promise<void> {
      hiddenRounds = 0;
      if (timer) clearTimeout(timer);
      return tick();
    },
  };
}

export interface Polled<T> {
  readonly data: T | null;
  /** The last error; data (if any) is from the last successful load. */
  readonly error: unknown;
  readonly loading: boolean;
  /** Load now. Resolves when done (never rejects). */
  refresh(): Promise<void>;
  /** Replace the data locally (e.g. after a mutation answered with the new state). */
  setData(d: T): void;
}

/** React wrapper: polls while mounted. Change `key` to start over (e.g. another ticket). */
export function usePoll<T>(load: () => Promise<T>, key: string, opts: Omit<PollerOptions<T>, 'load' | 'onData' | 'onError'> = {}): Polled<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const poller = useRef<ReturnType<typeof createPoller<T>> | null>(null);
  const { intervalMs, hiddenIntervalMs, maxHiddenMs, maxErrorMs } = opts;

  useEffect(() => {
    setData(null);
    setError(null);
    setLoading(true);
    const p = createPoller<T>({
      load: () => loadRef.current(),
      onData: (d) => {
        setData(d);
        setError(null);
        setLoading(false);
      },
      onError: (e) => {
        setError(e);
        setLoading(false);
      },
      ...(intervalMs !== undefined ? { intervalMs } : {}),
      ...(hiddenIntervalMs !== undefined ? { hiddenIntervalMs } : {}),
      ...(maxHiddenMs !== undefined ? { maxHiddenMs } : {}),
      ...(maxErrorMs !== undefined ? { maxErrorMs } : {}),
    });
    poller.current = p;
    void p.start();
    const wake = () => {
      if (document.visibilityState === 'visible') void p.wake();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      p.stop();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [key, intervalMs, hiddenIntervalMs, maxHiddenMs, maxErrorMs]);

  const refresh = useCallback(() => poller.current?.wake() ?? Promise.resolve(), []);
  return { data, error, loading, refresh, setData };
}
