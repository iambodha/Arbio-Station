import { StreamCursorSchema } from '@arbio-station/contracts';
import type { Request, Response } from 'express';
import { ProblemError } from '../errors.js';
import { headerOf, queryOf } from './request.js';

/** ADR 0005: an SSE comment line every 15 s keeps proxies from closing idle streams. */
export const DEFAULT_KEEPALIVE_MS = 15_000;

export interface SseMessage {
  readonly event?: string;
  readonly data: string;
  readonly id?: string;
}

export interface SseWriter {
  /** Writes one frame (`event:`, `data:` per line, `id:`); false once the client is gone. */
  send(message: SseMessage): boolean;
  /** Writes a `: <text>` comment line (keep-alive). */
  comment(text: string): boolean;
  /** Runs `fn` once when the client disconnects or the stream is closed. */
  onClose(fn: () => void): void;
  readonly closed: boolean;
  close(): void;
}

/**
 * Starts a text/event-stream response (200, no-cache, keep-alive) and returns its writer.
 * Every middleware header (security, CORS, request id) is already on the response.
 */
export const openSse = (res: Response): SseWriter => {
  let closed = false;
  const listeners: (() => void)[] = [];
  const end = () => {
    if (closed) return;
    closed = true;
    for (const fn of listeners.splice(0)) {
      try {
        fn();
      } catch {
        // A failing cleanup must not stop the others.
      }
    }
  };
  // res 'close' = response finished or connection lost (req 'close' fires once the body is read).
  res.on('close', end);
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const write = (text: string): boolean => {
    if (closed || res.writableEnded || res.destroyed) return false;
    res.write(text);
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
    comment: (text) => write(`: ${text}\n\n`),
    onClose: (fn) => {
      if (closed) fn();
      else listeners.push(fn);
    },
    get closed() {
      return closed;
    },
    close: () => {
      if (!res.writableEnded) res.end();
      end();
    },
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

/** A v1 SSE frame (`{ id, type, occurredAt, data }`, packages/contracts api/streams.ts). */
export interface StreamFrame {
  readonly id: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly data: unknown;
}

export interface FrameSource<F extends StreamFrame> {
  /** Frames after `cursor` (exclusive; undefined = from the start or "now"), oldest first. */
  replay(cursor: string | undefined): Promise<readonly F[]> | readonly F[];
  /** Live frames from now on; returns the unsubscribe function. */
  subscribe(listener: (frame: F) => void): () => void;
}

export interface StreamFramesOptions {
  readonly keepAliveMs?: number;
}

/**
 * Serves a v1 event stream: subscribes first, replays everything after the resume cursor, then
 * flushes what arrived meanwhile and goes live. Frames are deduplicated by id (a frame read by
 * the replay and published live is sent once); replays never re-run work. Frame on the wire:
 * `id: <cursor>`, `event: <type>`, `data: {"id","type","occurredAt","data"}`.
 */
export const streamFrames = async <F extends StreamFrame>(
  req: Request,
  res: Response,
  source: FrameSource<F>,
  options: StreamFramesOptions = {},
): Promise<void> => {
  const cursor = resumeCursorOf(req);
  const sent = new Set<string>();
  let live = false;
  const pending: F[] = [];
  const sse = openSse(res);
  const emit = (frame: F) => {
    if (sent.has(frame.id)) return;
    sent.add(frame.id);
    sse.send({ id: frame.id, event: frame.type, data: JSON.stringify(frame) });
  };
  const unsubscribe = source.subscribe((frame) => {
    if (live) emit(frame);
    else pending.push(frame);
  });
  sse.onClose(unsubscribe);
  const keepAlive = setInterval(
    () => sse.comment('ping'),
    options.keepAliveMs ?? DEFAULT_KEEPALIVE_MS,
  );
  sse.onClose(() => clearInterval(keepAlive));
  try {
    for (const frame of await source.replay(cursor)) emit(frame);
  } catch {
    // The stream is open already (200): end it; the client reconnects with its Last-Event-ID.
    sse.close();
    return;
  }
  for (const frame of pending.splice(0)) emit(frame);
  live = true;
};
