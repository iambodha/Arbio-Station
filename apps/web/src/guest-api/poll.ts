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

export interface Poller {
  start(): Promise<void>;
  stop(): void;
  /** Load now (a user action, the page became visible, back online) and reset the backoff. */
  wake(): Promise<void>;
}

/**
 * Polls `load` every `intervalMs` while the page is visible and backs off while it is hidden or
 * failing. Never overlaps two loads; a stopped poller ignores late results (generation guard).
 * (Myron's apps/guest/src/api/poll.ts, unchanged in behaviour.)
 */
export function createPoller<T>(o: PollerOptions<T>): Poller {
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
    inFlight = o
      .load()
      .then(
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
      )
      .finally(() => {
        if (gen !== generation) return;
        inFlight = null;
        schedule();
      });
    return inFlight;
  };

  return {
    start() {
      running = true;
      return tick();
    },
    stop() {
      running = false;
      generation += 1;
      inFlight = null;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    wake() {
      hiddenRounds = 0;
      if (timer) clearTimeout(timer);
      return tick();
    },
  };
}
