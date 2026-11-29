import { StreamCursorSchema } from '@arbio-station/contracts';
import type { Request, Response } from 'express';
import { ProblemError } from '../errors.js';
import { headerOf, queryOf } from './request.js';

/** ADR 0005: an SSE comment line every 15 s keeps proxies from closing idle streams. */
export const DEFAULT_KEEPALIVE_MS = 15_000;
/** Per-connection cap on what waits for a slow client (on top of Node's own write buffer). */
export const DEFAULT_MAX_QUEUED_BYTES = 1024 * 1024;
export const DEFAULT_MAX_QUEUED_FRAMES = 1_000;

export interface SseMessage {
  readonly event?: string;
  readonly data: string;
  readonly id?: string;
}

export interface SseOptions {
  /** Queue cap while the socket is backpressured; exceeding it closes the connection. */
  readonly maxQueuedBytes?: number;
  readonly maxQueuedFrames?: number;
}

export interface SseWriter {
  /**
   * Hands one frame to the client; frames always arrive in send order. While the socket is
   * backpressured (`res.write()` returned false) frames wait in a bounded per-connection queue
   * and are written on 'drain'.
   * - true: written, or queued behind the backpressure.
   * - false: the stream is closed and the frame is dropped: the client left, the response
   *   errored, close()/abort() ran, or this frame would exceed the queue cap — the connection is
   *   then destroyed, the client reconnects with its Last-Event-ID. false is final.
   */
  send(message: SseMessage): boolean;
  /** Writes a `: <text>` comment line (keep-alive); skipped while backpressured (data is pending). */
  comment(text: string): boolean;
  /** True while frames wait for the socket to drain. */
  readonly backpressured: boolean;
  /** Resolves true once nothing waits for 'drain' (at once if nothing does), false if the stream closes first. */
  drained(): Promise<boolean>;
  /** Runs `fn` once when the client disconnects or the stream is closed. */
  onClose(fn: () => void): void;
  readonly closed: boolean;
  /** Ends the response after the queued frames. */
  close(): void;
  /** Destroys the connection now, dropping queued frames (the client reconnects and resumes). */
  abort(): void;
}

/**
 * Starts a text/event-stream response (200, no-cache, keep-alive) and returns its writer.
 * Every middleware header (security, CORS, request id) is already on the response.
 * Memory per connection is bounded: Node's write buffer (high-water mark + one frame) plus at
 * most maxQueuedBytes / maxQueuedFrames (default 1 MiB / 1,000 frames) queued here.
 */
export const openSse = (res: Response, options: SseOptions = {}): SseWriter => {
  const maxBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
  const maxFrames = options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES;
  let closed = false;
  let backpressured = false;
  let queue: string[] = [];
  let queuedBytes = 0;
  const listeners: (() => void)[] = [];
  const waiters: ((drained: boolean) => void)[] = [];
  const settle = (drained: boolean) => {
    for (const resolve of waiters.splice(0)) resolve(drained);
  };
  const onDrain = () => {
    if (closed) return;
    if (queue.length > 0) {
      const chunk = queue.join('');
      queue = [];
      queuedBytes = 0;
      if (!res.write(chunk)) {
        res.once('drain', onDrain);
        return;
      }
    }
    backpressured = false;
    settle(true);
  };
  const end = () => {
    if (closed) return;
    closed = true;
    res.off('drain', onDrain);
    queue = [];
    queuedBytes = 0;
    settle(false);
    for (const fn of listeners.splice(0)) {
      try {
        fn();
      } catch {
        // A failing cleanup must not stop the others.
      }
    }
  };
  const abort = () => {
    if (!res.destroyed) res.destroy();
    end();
  };
  // res 'close' = response finished or connection lost (req 'close' fires once the body is read).
  res.on('close', end);
  res.on('error', abort);
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const write = (text: string): boolean => {
    if (closed || res.writableEnded || res.destroyed) return false;
    if (backpressured) {
      const bytes = Buffer.byteLength(text);
      if (queue.length >= maxFrames || queuedBytes + bytes > maxBytes) {
        abort();
        return false;
      }
      queue.push(text);
      queuedBytes += bytes;
      return true;
    }
    if (!res.write(text)) {
      backpressured = true;
      res.once('drain', onDrain);
    }
    return true;
  };
  return {
    send: ({ event, data, id }) =>
      write(
        `${[
          event ? `event: ${event}` : '',
          ...data.split(/\r\n|\r|\n/).map((line) => `data: ${line}`),
          id ? `id: ${id}` : '',
        ]
          .filter(Boolean)
          .join('\n')}\n\n`,
      ),
    comment: (text) => (backpressured && !closed ? true : write(`: ${text}\n\n`)),
    get backpressured() {
      return backpressured;
    },
    drained: () => {
      if (closed) return Promise.resolve(false);
      if (!backpressured) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => waiters.push(resolve));
    },
    onClose: (fn) => {
      if (closed) fn();
      else listeners.push(fn);
    },
    get closed() {
      return closed;
    },
    close: () => {
      if (!res.writableEnded && !res.destroyed) res.end(queue.join(''));
      end();
    },
    abort,
  };
};

/** The resume cursor of a stream request: `Last-Event-ID` wins over `?cursor=` (ADR 0005). */
export const resumeCursorOf = (req: Request): string | undefined => {
  const raw = headerOf(req, 'last-event-id') ?? queryOf(req).cursor;
  if (raw === undefined || raw === '') return undefined;
  const parsed = StreamCursorSchema.safeParse(raw);
  if (!parsed.success) throw new ProblemError('cursor_invalid', 400, 'Invalid stream cursor');
  return parsed.data;
};

/**
 * A v1 SSE frame (packages/contracts api/streams.ts): `{ id, eventId, type, resource, action,
 * occurredAt, data }` with eventId = id (the cursor) and resource/action derived from the dotted
 * type (change notices: from data.eventType). Build the envelope with the contract's
 * eventEnvelope(); the contract frame unions keep `type` literal, so F narrows by it.
 */
export interface StreamFrame {
  readonly id: string;
  readonly eventId: string;
  readonly type: string;
  readonly resource: string;
  readonly action: string;
  readonly occurredAt: string;
  readonly data: unknown;
}

export interface FrameSource<F extends StreamFrame> {
  /**
   * Frames after `cursor` (exclusive; undefined = from the start or "now"), oldest first. A
   * long durable backlog is an async iterable that pages until it has caught up: it is sent
   * page by page (waiting for a slow client) before the stream goes live, never cut off.
   */
  replay(
    cursor: string | undefined,
  ): Promise<readonly F[] | AsyncIterable<F>> | readonly F[] | AsyncIterable<F>;
  /** Live frames from now on, in log order (the order replay() returns them); returns the unsubscribe function. */
  subscribe(listener: (frame: F) => void): () => void;
}

export interface StreamFramesOptions extends SseOptions {
  readonly keepAliveMs?: number;
  /** Live frames held while the replay is sent; one more closes the stream (the client resumes). */
  readonly maxPendingFrames?: number;
}

/**
 * Dedupe for the replay → live handoff only. A frame can be both replayed and delivered live
 * only if it was published after subscribe() and read by replay(): it is among the newest
 * replayed frames and is held as pending. So the ids of the last `max` replayed frames are kept
 * (max = the pending cap: no more can overlap). Live frames come in log order, so the first one
 * that was not replayed is past the replay's high-water mark, and so is every later one: the set
 * is dropped then. Nothing is added once live; memory is bounded by `max` and is usually 0.
 */
export const createReplayHandoff = (max: number) => {
  const ids = new Set<string>();
  return {
    replayed(id: string): void {
      ids.add(id);
      if (ids.size > max) ids.delete(ids.values().next().value as string);
    },
    /** True for a live frame the replay already sent. */
    isDuplicate(id: string): boolean {
      if (ids.size === 0) return false;
      if (ids.delete(id)) return true;
      ids.clear();
      return false;
    },
    get size(): number {
      return ids.size;
    },
  };
};

/**
 * Serves a v1 event stream: subscribes first, replays everything after the resume cursor, then
 * flushes what arrived meanwhile and goes live. A frame both replayed and published live is sent
 * once (createReplayHandoff); replays never re-run work. The replay waits for a slow client to
 * drain; live frames cannot wait and go to openSse's bounded queue. A client that falls further
 * behind than that queue, or whose replay is overtaken by more than maxPendingFrames new frames,
 * is disconnected and resumes from its Last-Event-ID. Frame on the wire: `id: <cursor>`,
 * `event: <type>`, `data: {"id","eventId","type","resource","action","occurredAt","data"}`.
 */
export const streamFrames = async <F extends StreamFrame>(
  req: Request,
  res: Response,
  source: FrameSource<F>,
  options: StreamFramesOptions = {},
): Promise<void> => {
  const cursor = resumeCursorOf(req);
  const maxPending = options.maxPendingFrames ?? DEFAULT_MAX_QUEUED_FRAMES;
  const sse = openSse(res, options);
  const handoff = createReplayHandoff(maxPending);
  const pending: F[] = [];
  let live = false;
  const send = (frame: F) =>
    sse.send({ id: frame.id, event: frame.type, data: JSON.stringify(frame) });
  /** Sends one frame; false once the stream is closed. Waits while the client is behind. */
  const deliver = async (frame: F) => send(frame) && (!sse.backpressured || (await sse.drained()));
  const unsubscribe = source.subscribe((frame) => {
    if (sse.closed) return;
    if (!live) {
      if (pending.push(frame) > maxPending) sse.abort();
    } else if (!handoff.isDuplicate(frame.id)) send(frame);
  });
  sse.onClose(unsubscribe);
  const keepAlive = setInterval(
    () => sse.comment('ping'),
    options.keepAliveMs ?? DEFAULT_KEEPALIVE_MS,
  );
  sse.onClose(() => clearInterval(keepAlive));
  try {
    for await (const frame of await source.replay(cursor)) {
      handoff.replayed(frame.id);
      if (!(await deliver(frame))) return;
    }
  } catch {
    // The stream is open already (200): end it; the client reconnects with its Last-Event-ID.
    sse.close();
    return;
  }
  // Frames published meanwhile (also while waiting for drain above) are flushed in order.
  while (pending.length > 0) {
    const frame = pending.shift() as F;
    if (!handoff.isDuplicate(frame.id) && !(await deliver(frame))) return;
  }
  live = true;
};
