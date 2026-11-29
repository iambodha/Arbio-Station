/**
 * GET /stream reader. fetch-based (not EventSource) so the same code works in browsers
 * (cookies via credentials: 'include') and Node (pass a Cookie header). Events:
 * `ready` once, `event` per committed domain event, `heartbeat` every 15 s.
 */
import { type FetchLike, joinUrl } from './http.js';

/**
 * `event: event` payload (FROZEN CONTRACT, docs/product/CONTRACTS.md). Clients refetch only what
 * changed: the row of `ticketId` (and its detail if open), the conversation, or the inbox.
 * `id: streamId:seq`; reconnecting with `Last-Event-ID` replays what was missed within a bounded
 * window, otherwise the server sends `event: reset` and the client refetches everything once.
 */
export interface StreamNotice {
  readonly streamId: string;
  readonly seq: number;
  readonly type: string;
  readonly occurredAt: string;
  readonly resource: 'ticket' | 'conversation' | 'station' | 'policy';
  readonly ticketId: string | null;
  readonly conversationId: string | null;
}

export type StreamMessage =
  | { readonly event: 'ready'; readonly data: { readonly at: string } }
  | { readonly event: 'heartbeat'; readonly data: { readonly at: string } }
  | { readonly event: 'reset'; readonly data: { readonly at: string } }
  | { readonly event: 'event'; readonly id: string; readonly data: StreamNotice };

export interface StreamOptions {
  readonly baseUrl: string;
  readonly fetch?: FetchLike;
  readonly headers?: Record<string, string>;
  readonly onMessage: (msg: StreamMessage) => void;
  readonly onError?: (err: unknown) => void;
  /** Reconnect after a drop (default true, 2 s back-off). */
  readonly reconnect?: boolean;
}

/** Parses an SSE text stream into { event, id, data } frames. Exported for tests. */
export const parseSseChunk = (
  buffer: string,
): { frames: { event: string; id?: string; data: string }[]; rest: string } => {
  const frames: { event: string; id?: string; data: string }[] = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  for (const part of parts) {
    let event = 'message';
    let id: string | undefined;
    const data: string[] = [];
    for (const line of part.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i === -1 ? line : line.slice(0, i);
      const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'id') id = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0) frames.push({ event, ...(id ? { id } : {}), data: data.join('\n') });
  }
  return { frames, rest };
};

/** Subscribes to /stream. Returns an unsubscribe function. */
export const subscribeStream = (opts: StreamOptions): (() => void) => {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => globalThis.fetch(i, init));
  let stopped = false;
  let controller: AbortController | null = null;
  /** Sent back on reconnect so the server replays what was missed (or answers reset). */
  let lastEventId: string | null = null;

  const run = async (): Promise<void> => {
    while (!stopped) {
      controller = new AbortController();
      try {
        const res = await doFetch(joinUrl(opts.baseUrl, '/stream'), {
          headers: {
            accept: 'text/event-stream',
            ...opts.headers,
            ...(lastEventId ? { 'last-event-id': lastEventId } : {}),
          },
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`stream: HTTP ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { frames, rest } = parseSseChunk(buffer);
          buffer = rest;
          for (const f of frames) {
            try {
              const data = JSON.parse(f.data) as unknown;
              if (f.event === 'event' && f.id) lastEventId = f.id;
              opts.onMessage({ event: f.event, id: f.id, data } as StreamMessage);
            } catch (err) {
              opts.onError?.(err);
            }
          }
        }
      } catch (err) {
        if (stopped) return;
        opts.onError?.(err);
      }
      if (stopped || opts.reconnect === false) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  void run();
  return () => {
    stopped = true;
    controller?.abort();
  };
};
