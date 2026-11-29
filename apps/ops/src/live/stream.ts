import { type FetchLike, joinUrl, parseSseChunk, type StreamNotice } from '@arbio-station/api-client';

/** What the header shows. `offline` means the stream stopped (signed out, or stopped by the app). */
export type StreamState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface StreamHub {
  start(): void;
  stop(): void;
  state(): StreamState;
  onState(fn: (s: StreamState) => void): () => void;
  /** One committed domain event (targeted refetch). */
  onNotice(fn: (n: StreamNotice) => void): () => void;
  /** The server could not replay what we missed: refetch everything once. */
  onReset(fn: () => void): () => void;
}

export interface StreamHubOptions {
  readonly baseUrl: string;
  readonly fetch?: FetchLike;
  /** 401 from /stream: the session is gone. The hub stops. */
  readonly onUnauthorized?: () => void;
  /** First reconnect delay (doubles up to maxBackoffMs). */
  readonly backoffMs?: number;
  readonly maxBackoffMs?: number;
  /** No byte for this long (heartbeats come every 15 s) → reconnect. */
  readonly idleTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * ONE `GET /stream` connection for the whole app. It keeps the last event id and sends it as
 * `Last-Event-ID` on reconnect, so the server replays what was missed (or sends `reset`).
 */
export function createStreamHub(opts: StreamHubOptions): StreamHub {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => globalThis.fetch(i, init));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = opts.backoffMs ?? 1000;
  const max = opts.maxBackoffMs ?? 15_000;
  const idle = opts.idleTimeoutMs ?? 45_000;

  const stateFns = new Set<(s: StreamState) => void>();
  const noticeFns = new Set<(n: StreamNotice) => void>();
  const resetFns = new Set<() => void>();
  let current: StreamState = 'offline';
  let running = false;
  let controller: AbortController | null = null;
  let lastEventId: string | null = null;
  let generation = 0;

  const setState = (s: StreamState) => {
    if (s === current) return;
    current = s;
    for (const fn of [...stateFns]) fn(s);
  };
  const emitReset = () => {
    for (const fn of [...resetFns]) fn();
  };

  const loop = async (gen: number) => {
    let delay = base;
    let connectedBefore = false;
    while (running && gen === generation) {
      setState(connectedBefore ? 'reconnecting' : 'connecting');
      const ctl = new AbortController();
      controller = ctl;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const kick = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => ctl.abort(), idle);
      };
      try {
        kick();
        const headers: Record<string, string> = { accept: 'text/event-stream' };
        if (lastEventId) headers['last-event-id'] = lastEventId;
        const res = await doFetch(joinUrl(opts.baseUrl, '/stream'), { headers, credentials: 'include', signal: ctl.signal });
        if (res.status === 401) {
          clearTimeout(watchdog);
          running = false;
          setState('offline');
          opts.onUnauthorized?.();
          return;
        }
        if (!res.ok || !res.body) throw new Error(`stream: HTTP ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          kick();
          buffer += decoder.decode(value, { stream: true });
          const { frames, rest } = parseSseChunk(buffer);
          buffer = rest;
          for (const f of frames) {
            let data: unknown;
            try {
              data = JSON.parse(f.data);
            } catch {
              continue;
            }
            if (f.event === 'ready') {
              const missedWithoutReplay = connectedBefore && !lastEventId;
              connectedBefore = true;
              delay = base;
              setState('live');
              // Without an event id the server cannot replay the gap: refetch once.
              if (missedWithoutReplay) emitReset();
            } else if (f.event === 'reset') {
              emitReset();
            } else if (f.event === 'event') {
              if (f.id) lastEventId = f.id;
              const n = data as StreamNotice;
              for (const fn of [...noticeFns]) fn(n);
            }
          }
        }
      } catch {
        // Network drop, abort or idle timeout: fall through to the reconnect.
      } finally {
        clearTimeout(watchdog);
      }
      if (!running || gen !== generation) return;
      setState('reconnecting');
      await sleep(delay);
      delay = Math.min(max, delay * 2);
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      generation += 1;
      void loop(generation);
    },
    stop() {
      running = false;
      generation += 1;
      controller?.abort();
      setState('offline');
    },
    state: () => current,
    onState(fn) {
      stateFns.add(fn);
      return () => stateFns.delete(fn);
    },
    onNotice(fn) {
      noticeFns.add(fn);
      return () => noticeFns.delete(fn);
    },
    onReset(fn) {
      resetFns.add(fn);
      return () => resetFns.delete(fn);
    },
  };
}
