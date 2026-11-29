import type { z } from 'zod';
import type { LiveState, Problem } from '../types';
import { Http, operation, pathFor, problem } from './http';

export interface SseFrame { id: string; event: string; data: string }
/** Incremental line parser: CR, LF, CRLF (including split delimiters), comments and multiline data. */
export class SseParser {
  private buffer = '';
  private id = '';
  private event = '';
  private data: string[] = [];
  retry: number | undefined;
  push(chunk: string): SseFrame[] {
    this.buffer += chunk;
    const frames: SseFrame[] = [];
    for (;;) {
      const match = /[\r\n]/.exec(this.buffer);
      if (!match) break;
      const i = match.index;
      if (this.buffer[i] === '\r' && i + 1 === this.buffer.length) break;
      const line = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(i + (this.buffer.slice(i, i + 2) === '\r\n' ? 2 : 1));
      if (!line) {
        if (this.data.length) frames.push({ id: this.id, event: this.event || 'message', data: this.data.join('\n') });
        this.event = ''; this.data = [];
      } else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'id' && !value.includes('\0')) this.id = value;
        else if (field === 'event') this.event = value;
        else if (field === 'data') this.data.push(value);
        else if (field === 'retry' && /^\d+$/.test(value)) this.retry = Math.min(30_000, Math.max(100, Number(value)));
      }
    }
    if (this.buffer.length + this.data.reduce((n, s) => n + s.length, 0) > 1_000_000) throw { ...problem(502, 'Event stream frame too large'), type: 'stream_protocol_error' };
    return frames;
  }
}
const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) { resolve(); return; }
  const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); resolve(); };
  const timer = setTimeout(end, ms);
  signal.addEventListener('abort', end, { once: true });
});
export async function* stream<T extends z.ZodType>(http: Http, id: string, schema: T, options: {
  params?: Record<string, string>; cursor?: string; signal: AbortSignal;
  onLive?: (state: LiveState) => void; onReconnect?: () => void;
}): AsyncGenerator<z.infer<T>> {
  let cursor = options.cursor;
  let failures = 0;
  let lastActivity = Date.now();
  let connected = false;
  let retryHint: number | undefined;
  const seen = new Set<string>();
  const staleMs = http.options.staleMs ?? 45_000;
  const staleTimer = setInterval(() => { if (Date.now() - lastActivity >= staleMs) options.onLive?.('stale'); }, Math.min(staleMs, 1000));
  try {
    while (!options.signal.aborted) {
      const connection = new AbortController();
      const abort = () => connection.abort();
      options.signal.addEventListener('abort', abort, { once: true });
      let heartbeat: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const headers = new Headers({ Accept: 'text/event-stream' });
        if (cursor) headers.set('Last-Event-ID', cursor);
        heartbeat = setTimeout(() => connection.abort(), staleMs);
        const response = await http.fetcher(http.base + pathFor(id, options.params), { credentials: 'include', headers, signal: connection.signal });
        await http.check(response, id);
        if (response.status !== operation(id).success.status) throw { ...problem(502, 'Unexpected event stream status'), type: 'stream_protocol_error' };
        clearTimeout(heartbeat);
        if (!response.body || !response.headers.get('Content-Type')?.includes('text/event-stream')) throw { ...problem(502, 'Invalid event stream'), type: 'stream_protocol_error' };
        if (connected) options.onReconnect?.();
        connected = true;
        lastActivity = Date.now();
        failures = 0;
        options.onLive?.('live');
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();
        for (;;) {
          heartbeat = setTimeout(() => { options.onLive?.('stale'); connection.abort(); }, staleMs);
          const next = await reader.read();
          clearTimeout(heartbeat);
          if (next.done) throw problem(0, 'Event stream disconnected');
          lastActivity = Date.now(); failures = 0; options.onLive?.('live');
          const frames = parser.push(decoder.decode(next.value, { stream: true }));
          retryHint = parser.retry ?? retryHint;
          for (const frame of frames) {
            let payload: z.infer<T>;
            try {
              payload = schema.parse(JSON.parse(frame.data));
              const envelope = payload as { id: string; type: string };
              if (envelope.id !== frame.id || envelope.type !== frame.event) throw new Error('Mismatched frame');
            } catch { throw { ...problem(502, 'Invalid event stream frame'), type: 'stream_protocol_error' }; }
            if (seen.has(frame.id)) continue;
            yield payload;
            // Advance only after the consumer has processed the frame.
            cursor = frame.id; seen.add(frame.id);
            if (seen.size > 1000) seen.delete(seen.values().next().value!);
          }
        }
      } catch (e) {
        if (options.signal.aborted) return;
        const status = (e as Problem)?.status;
        if ((e as Problem)?.retryAfterSeconds) retryHint = Math.min(300_000, (e as Problem).retryAfterSeconds! * 1000);
        if ((e as Problem)?.type === 'cursor_invalid' && status === 400 && cursor) {
          cursor = undefined; seen.clear(); options.onReconnect?.();
        } else if ((status && status >= 400 && status < 500 && status !== 408 && status !== 429) || status === 501 || (e as Problem)?.type === 'stream_protocol_error') {
          options.onLive?.('stale'); throw e;
        }
        options.onLive?.(Date.now() - lastActivity >= staleMs ? 'stale' : 'reconnecting');
      } finally {
        clearTimeout(heartbeat);
        connection.abort();
        await reader?.cancel().catch(() => {});
        options.signal.removeEventListener('abort', abort);
      }
      await pause(Math.min(30_000, (retryHint ?? http.options.retryMs ?? 500) * 2 ** Math.min(failures++, 6)), options.signal);
    }
  } finally { clearInterval(staleTimer); }
}
