import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { createPoller, type Poller } from './poll';

/**
 * ONE query cache for all guest reads. Keyed resources (`stay`, `cases`, `case:<id>`, `requests`,
 * `notifications`):
 * - a single request in flight per key (screens and pollers share it);
 * - subscribers read snapshots through useSyncExternalStore;
 * - one poller per key while anybody is subscribed (Myron's poll behaviour: no overlap, hidden-tab
 *   and error backoff, wake on visibility/online);
 * - a failed refresh keeps the last data and records the error, so screens can say "may be out of
 *   date" instead of going blank;
 * - `invalidate(key | prefix)` after mutations reloads what is on screen.
 * Never put access codes here (the backup-code response is component state only).
 */

export interface QueryState<T> {
  readonly data: T | undefined;
  /** The last error; `data` (if any) is from the last successful load. */
  readonly error: unknown;
  readonly loading: boolean;
  readonly updatedAt: number | null;
}

export type Fetcher<T> = (signal: AbortSignal) => Promise<T>;

const EMPTY: QueryState<never> = Object.freeze({ data: undefined, error: null, loading: false, updatedAt: null });

const matches = (key: string, match: string) => key === match || key.startsWith(`${match}:`);

export class QueryCache {
  private readonly states = new Map<string, QueryState<unknown>>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly fetchers = new Map<string, Fetcher<unknown>>();
  private readonly pollers = new Map<string, { poller: Poller; users: number }>();
  private readonly versions = new Map<string, number>();
  private readonly aborts = new Set<AbortController>();
  private generation = 0;
  private wakeInstalled = false;

  get<T>(key: string): QueryState<T> {
    return (this.states.get(key) ?? EMPTY) as QueryState<T>;
  }

  subscribe(key: string, cb: () => void): () => void {
    const set = this.listeners.get(key) ?? new Set<() => void>();
    this.listeners.set(key, set);
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0 && this.listeners.get(key) === set) this.listeners.delete(key);
    };
  }

  /** How to load `key`. Registering again replaces the loader (same resource, same semantics). */
  register<T>(key: string, fetcher: Fetcher<T>): void {
    this.fetchers.set(key, fetcher);
  }

  /** Load `key` now, joining a request already in flight. Never rejects (the error lands in the state). */
  fetch(key: string): Promise<void> {
    return this.run(key).then(
      () => undefined,
      () => undefined,
    );
  }

  /** Replace the data of `key` (e.g. a mutation answered with the new resource). */
  setData<T>(key: string, data: T): void {
    this.set(key, { data, error: null, loading: false, updatedAt: Date.now() });
  }

  /**
   * Mark `match` (an exact key, or a prefix: 'case' matches 'case:<id>') as out of date. Keys on
   * screen reload now; the rest are dropped so the next screen loads them fresh.
   */
  invalidate(match: string): Promise<void> {
    const keys = new Set([...this.states.keys(), ...this.inFlight.keys()].filter((k) => matches(k, match)));
    const loads: Promise<void>[] = [];
    for (const key of keys) {
      this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
      if (this.listeners.has(key)) {
        const p = this.pollers.get(key);
        loads.push(p ? p.poller.wake() : this.fetch(key));
      } else if (!this.inFlight.has(key)) {
        this.states.delete(key);
      }
    }
    return Promise.all(loads).then(() => undefined);
  }

  /** Poll `key` while at least one caller holds the returned stop function. */
  poll(key: string, intervalMs: number): () => void {
    this.installWake();
    let entry = this.pollers.get(key);
    if (!entry) {
      const poller = createPoller<unknown>({ load: () => this.run(key), onData: () => {}, onError: () => {}, intervalMs });
      entry = { poller, users: 0 };
      this.pollers.set(key, entry);
      void poller.start();
    }
    const held = entry;
    held.users += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.users -= 1;
      if (held.users === 0 && this.pollers.get(key) === held) {
        held.poller.stop();
        this.pollers.delete(key);
      }
    };
  }

  /** Page visible again / back online: refresh everything that is polled right now. */
  wakeAll(): void {
    for (const { poller } of this.pollers.values()) void poller.wake();
  }

  /** Forget everything (the guest token changed or access ended). Late answers are ignored. */
  clear(): void {
    this.generation += 1;
    for (const c of this.aborts) c.abort();
    this.aborts.clear();
    for (const { poller } of this.pollers.values()) poller.stop();
    this.pollers.clear();
    this.inFlight.clear();
    this.versions.clear();
    const keys = [...this.states.keys()];
    this.states.clear();
    for (const key of keys) this.notify(key);
  }

  private set(key: string, next: QueryState<unknown>): void {
    this.states.set(key, next);
    this.notify(key);
  }

  private notify(key: string): void {
    const set = this.listeners.get(key);
    if (set) for (const cb of [...set]) cb();
  }

  private run(key: string): Promise<unknown> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const fetcher = this.fetchers.get(key);
    if (!fetcher) return Promise.resolve(undefined);
    const gen = this.generation;
    const version = this.versions.get(key) ?? 0;
    const ctl = new AbortController();
    this.aborts.add(ctl);
    this.set(key, { ...this.get(key), loading: true });
    const settle = () => {
      this.aborts.delete(ctl);
      if (this.inFlight.get(key) === p) this.inFlight.delete(key);
    };
    const p: Promise<unknown> = fetcher(ctl.signal).then(
      (data) => {
        settle();
        if (gen !== this.generation) return data;
        this.set(key, { data, error: null, loading: false, updatedAt: Date.now() });
        // Invalidated while this request was running: its answer may predate the change.
        if ((this.versions.get(key) ?? 0) !== version && this.listeners.has(key)) void this.fetch(key);
        return data;
      },
      (error: unknown) => {
        settle();
        if (gen === this.generation) this.set(key, { ...this.get(key), error, loading: false });
        throw error;
      },
    );
    this.inFlight.set(key, p);
    return p;
  }

  private installWake(): void {
    if (this.wakeInstalled || typeof document === 'undefined' || typeof window === 'undefined') return;
    this.wakeInstalled = true;
    const wake = () => {
      if (document.visibilityState === 'visible') this.wakeAll();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
  }
}

export interface Query<T> extends QueryState<T> {
  /** A request for this key is running right now (also background refreshes). */
  readonly fetching: boolean;
  /** Load now. Resolves when done (never rejects). */
  refresh(): Promise<void>;
}

/**
 * Subscribe a component to `key`. `loading` means "no answer yet" (neither data nor error), so a
 * screen shows Loading → data, or Loading → error, and an error state does not flicker back to
 * Loading on every background retry. `key = null` subscribes to nothing.
 */
export function useQuery<T>(cache: QueryCache, key: string | null, fetcher: Fetcher<T>, intervalMs?: number): Query<T> {
  const subscribe = useCallback((cb: () => void) => (key ? cache.subscribe(key, cb) : () => {}), [cache, key]);
  const snapshot = useCallback((): QueryState<T> => (key ? cache.get<T>(key) : EMPTY), [cache, key]);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  // The loader is fixed per key (resources are defined once in queries.ts).
  // biome-ignore lint/correctness/useExhaustiveDependencies: fetcher is a function of key
  useEffect(() => {
    if (!key) return;
    cache.register(key, fetcher);
    if (intervalMs !== undefined) return cache.poll(key, intervalMs);
    void cache.fetch(key);
    return undefined;
  }, [cache, key, intervalMs]);

  const refresh = useCallback(() => (key ? cache.fetch(key) : Promise.resolve()), [cache, key]);
  const loading = key !== null && state.data === undefined && state.error == null;
  return { ...state, loading, fetching: state.loading, refresh };
}
