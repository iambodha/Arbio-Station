import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import {
  type AgentStreamEvent,
  type ChangeNoticeFrame,
  type ConversationStreamEvent,
  type DomainEventFrame,
  eventEnvelope,
  type GuestStreamEvent,
  pageOf,
} from '@arbio-station/contracts';
import express, { type Response as ExpressResponse } from 'express';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { createErrorHandler } from '../src/errors.js';
import {
  type FrameSource,
  handle,
  openSse,
  pageQueryOf,
  parseBody,
  parseParams,
  type StreamFrame,
  sendPage,
  streamFrames,
} from '../src/http/index.js';
import { createReplayHandoff } from '../src/http/sse.js';
import { silentLogger } from '../src/logging/logger.js';
import { DEFAULT_BODY_LIMITS, requestSizeLimit } from '../src/security/body-limit.js';
import { type Served, serve } from './helpers/http.js';

/** The shared helpers route modules use (apps/api/src/http): parse → service → map. */

const servers: Served[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const frame = (n: number, pad?: string): StreamFrame => ({
  ...eventEnvelope(`c:${n}`, 'case.updated'),
  occurredAt: '2026-11-28T10:00:00.000Z',
  data: pad === undefined ? { n } : { n, pad },
});

/** A tiny event source: an append-only log plus live listeners (append + notify = publish). */
const source = () => {
  const log: StreamFrame[] = [];
  const listeners = new Set<(f: StreamFrame) => void>();
  const src: FrameSource<StreamFrame> & {
    publish(f: StreamFrame): void;
    append(f: StreamFrame): void;
    notify(f: StreamFrame): void;
    live(): number;
  } = {
    replay: (cursor) => {
      const at = cursor ? log.findIndex((f) => f.id === cursor) : -1;
      return log.slice(at + 1);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    append: (f) => {
      log.push(f);
    },
    notify: (f) => {
      for (const fn of listeners) fn(f);
    },
    publish: (f) => {
      src.append(f);
      src.notify(f);
    },
    live: () => listeners.size,
  };
  return src;
};

const serveApp = async (mount: (a: express.Express) => void) => {
  const a = express();
  a.use(requestSizeLimit(DEFAULT_BODY_LIMITS));
  mount(a);
  a.use(createErrorHandler(silentLogger));
  const served = await serve(a);
  servers.push(served);
  return served;
};
const app = async (mount: (a: express.Express) => void) => (await serveApp(mount)).request;

/** A response stub whose write() returns `accept` (false = Node's buffer is over its mark). */
class FakeRes extends EventEmitter {
  readonly writes: string[] = [];
  accept = true;
  writableEnded = false;
  destroyed = false;
  ended: string | undefined;
  status() {
    return this;
  }
  setHeader() {
    return this;
  }
  flushHeaders() {}
  write(chunk: string) {
    this.writes.push(chunk);
    return this.accept;
  }
  end(chunk?: string) {
    this.ended = chunk ?? '';
    this.writableEnded = true;
    this.emit('close');
    return this;
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
}
const fakeSse = (options?: Parameters<typeof openSse>[1]) => {
  const r = new FakeRes();
  const sse = openSse(r as unknown as ExpressResponse, options);
  const closed = vi.fn();
  sse.onClose(closed);
  return { r, sse, closed };
};

describe('openSse flow control (write() returning false)', () => {
  it('queues frames while write() returns false and flushes them in order on drain', async () => {
    const { r, sse } = fakeSse();
    r.accept = false;
    expect(sse.send({ data: 'a' })).toBe(true);
    expect(sse.backpressured).toBe(true);
    expect(sse.send({ data: 'b' })).toBe(true);
    expect(sse.comment('ping')).toBe(true);
    expect(sse.send({ data: 'c', id: 'c:3' })).toBe(true);
    expect(r.writes).toEqual(['data: a\n\n']);
    const wait = sse.drained();
    r.accept = true;
    r.emit('drain');
    expect(r.writes).toEqual(['data: a\n\n', 'data: b\n\ndata: c\nid: c:3\n\n']);
    expect(sse.backpressured).toBe(false);
    expect(await wait).toBe(true);
    expect(await sse.drained()).toBe(true);
  });

  it('stays backpressured while the flush itself fills the buffer again', async () => {
    const { r, sse } = fakeSse();
    r.accept = false;
    sse.send({ data: 'a' });
    sse.send({ data: 'b' });
    let drained: boolean | undefined;
    void sse.drained().then((d) => {
      drained = d;
    });
    r.emit('drain');
    expect(r.writes).toEqual(['data: a\n\n', 'data: b\n\n']);
    await sleep(0);
    expect(sse.backpressured).toBe(true);
    expect(drained).toBeUndefined();
    r.accept = true;
    r.emit('drain');
    await sleep(0);
    expect(drained).toBe(true);
  });

  it.each([
    ['frames', { maxQueuedFrames: 3 }, 3],
    ['bytes', { maxQueuedBytes: 30 }, 2],
  ])(
    'destroys a client that falls behind the %s cap (no unbounded buffering)',
    async (_, options, fits) => {
      const { r, sse, closed } = fakeSse(options);
      r.accept = false;
      expect(sse.send({ data: '0000' })).toBe(true);
      const accepted: boolean[] = [];
      for (let n = 1; n <= 10; n++) accepted.push(sse.send({ data: `000${n % 10}` }));
      // 'data: 0001\n\n' is 12 bytes: 2 fit in 30 bytes, 3 in a 3-frame queue; then the cap closes.
      expect(accepted).toEqual([...Array(fits).fill(true), ...Array(10 - fits).fill(false)]);
      expect(r.destroyed).toBe(true);
      expect(sse.closed).toBe(true);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(await sse.drained()).toBe(false);
      r.emit('drain');
      expect(r.writes).toHaveLength(1);
    },
  );

  it('a disconnect while waiting for drain cancels the wait and drops the queue', async () => {
    const { r, sse, closed } = fakeSse();
    r.accept = false;
    sse.send({ data: 'a' });
    sse.send({ data: 'b' });
    const wait = sse.drained();
    r.emit('close');
    expect(await wait).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(sse.send({ data: 'c' })).toBe(false);
    expect(sse.comment('ping')).toBe(false);
    r.emit('drain');
    expect(r.writes).toEqual(['data: a\n\n']);
  });

  it('a response error destroys the connection and closes the writer', async () => {
    const { r, sse, closed } = fakeSse();
    r.accept = false;
    sse.send({ data: 'a' });
    const wait = sse.drained();
    r.emit('error', new Error('EPIPE'));
    expect(r.destroyed).toBe(true);
    expect(await wait).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(sse.send({ data: 'b' })).toBe(false);
  });

  it('close() ends the response after the queued frames', () => {
    const { r, sse, closed } = fakeSse();
    r.accept = false;
    sse.send({ data: 'a' });
    sse.send({ data: 'b' });
    sse.close();
    expect(r.ended).toBe('data: b\n\n');
    expect(r.destroyed).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('replay → live handoff dedupe', () => {
  it('drops a replayed id once when it comes live, and forgets everything at the first new frame', () => {
    const handoff = createReplayHandoff(3);
    for (const id of ['a', 'b', 'c', 'd', 'e']) handoff.replayed(id);
    expect(handoff.size).toBe(3);
    expect(handoff.isDuplicate('c')).toBe(true);
    expect(handoff.isDuplicate('d')).toBe(true);
    expect(handoff.isDuplicate('f')).toBe(false);
    expect(handoff.size).toBe(0);
    expect(handoff.isDuplicate('e')).toBe(false);
  });

  it('keeps no bookkeeping after many live frames', () => {
    const handoff = createReplayHandoff(1_000);
    for (let n = 0; n < 5_000; n++) handoff.replayed(`r:${n}`);
    expect(handoff.size).toBe(1_000);
    let maxSize = 0;
    for (let n = 0; n < 10_000; n++) {
      expect(handoff.isDuplicate(`l:${n}`)).toBe(false);
      maxSize = Math.max(maxSize, handoff.size);
    }
    expect(handoff.size).toBe(0);
    expect(maxSize).toBe(0);
  });
});

/** Reads SSE frames (id/event/data) until `count` arrived. */
const readFrames = async (res: Response, count: number) => {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: { id?: string; event?: string; data: string }[] = [];
  while (frames.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (!raw.startsWith(':')) {
        const f: { id?: string; event?: string; data: string } = { data: '' };
        for (const line of raw.split('\n')) {
          if (line.startsWith('id: ')) f.id = line.slice(4);
          if (line.startsWith('event: ')) f.event = line.slice(7);
          if (line.startsWith('data: ')) f.data += line.slice(6);
        }
        frames.push(f);
      }
      idx = buffer.indexOf('\n\n');
    }
  }
  await reader.cancel();
  return frames;
};

describe('streamFrames (v1 SSE)', () => {
  it('replays after Last-Event-ID, then goes live, in the v1 frame format', async () => {
    const src = source();
    for (const n of [1, 2, 3]) src.publish(frame(n));
    const request = await app((a) => a.get('/events', (req, res) => streamFrames(req, res, src)));
    const res = await request('/events', { headers: { 'last-event-id': 'c:1' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const pending = readFrames(res, 3);
    await new Promise((r) => setTimeout(r, 50));
    src.publish(frame(4));
    const frames = await pending;
    expect(frames.map((f) => f.id)).toEqual(['c:2', 'c:3', 'c:4']);
    expect(frames[0]?.event).toBe('case.updated');
    expect(JSON.parse(frames[0]?.data ?? '')).toEqual(frame(2));
    expect(JSON.parse(frames[0]?.data ?? '')).toMatchObject({
      id: 'c:2',
      eventId: 'c:2',
      resource: 'case',
      action: 'updated',
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(src.live()).toBe(0);
  });

  it('serves every contract stream union as-is (eventId/resource/action, literal types)', () => {
    expectTypeOf<ConversationStreamEvent>().toExtend<StreamFrame>();
    expectTypeOf<GuestStreamEvent>().toExtend<StreamFrame>();
    expectTypeOf<AgentStreamEvent>().toExtend<StreamFrame>();
    expectTypeOf<DomainEventFrame>().toExtend<StreamFrame>();
    expectTypeOf<ChangeNoticeFrame>().toExtend<StreamFrame>();
    // A FrameSource of a contract union keeps the literal discriminator (no widening to string).
    expectTypeOf<Parameters<FrameSource<ConversationStreamEvent>['subscribe']>[0]>()
      .parameter(0)
      .toEqualTypeOf<ConversationStreamEvent>();
    expectTypeOf<ConversationStreamEvent['type']>().not.toEqualTypeOf<string>();
  });

  it('accepts ?cursor= on first connect and refuses a malformed cursor (400 problem+json)', async () => {
    const src = source();
    for (const n of [1, 2]) src.publish(frame(n));
    const request = await app((a) =>
      a.get('/v1/events', (req, res) => streamFrames(req, res, src)),
    );
    const frames = await readFrames(await request('/v1/events?cursor=c:1'), 1);
    expect(frames.map((f) => f.id)).toEqual(['c:2']);
    const bad = await request('/v1/events', { headers: { 'last-event-id': 'not a cursor!' } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ type: 'cursor_invalid' });
  });

  it('sends a frame published during an async replay once (replay/pending overlap)', async () => {
    const src = source();
    for (const n of [1, 2]) src.publish(frame(n));
    const overlapping: FrameSource<StreamFrame> = {
      subscribe: src.subscribe,
      replay: async (cursor) => {
        // Committed and published after subscribe(), before the replay reads the log.
        src.publish(frame(3));
        src.publish(frame(4));
        await sleep(10);
        return src.replay(cursor);
      },
    };
    const request = await app((a) =>
      a.get('/events', (req, res) => streamFrames(req, res, overlapping)),
    );
    const pending = readFrames(
      await request('/events', { headers: { 'last-event-id': 'c:1' } }),
      4,
    );
    await sleep(50);
    src.publish(frame(5));
    expect((await pending).map((f) => f.id)).toEqual(['c:2', 'c:3', 'c:4', 'c:5']);
  });

  it('dedupes a live notification that lags the replay, then stops deduping', async () => {
    const src = source();
    src.publish(frame(1));
    const lagging: FrameSource<StreamFrame> = {
      subscribe: src.subscribe,
      replay: (cursor) => {
        // c:2 is in the log (so replayed), but its live notification only arrives later.
        src.append(frame(2));
        setTimeout(() => src.notify(frame(2)), 30);
        return src.replay(cursor);
      },
    };
    const request = await app((a) =>
      a.get('/events', (req, res) => streamFrames(req, res, lagging)),
    );
    const pending = readFrames(
      await request('/events', { headers: { 'last-event-id': 'c:1' } }),
      3,
    );
    await sleep(80);
    src.publish(frame(3));
    src.publish(frame(4));
    expect((await pending).map((f) => f.id)).toEqual(['c:2', 'c:3', 'c:4']);
  });

  it('paces a replay larger than the queue cap by drain instead of dropping the client', async () => {
    const src = source();
    const pad = 'r'.repeat(1024);
    for (let n = 1; n <= 3_000; n++) src.publish(frame(n, pad)); // ~3.4 MB > 1 MiB queue cap
    const request = await app((a) => a.get('/events', (req, res) => streamFrames(req, res, src)));
    const frames = await readFrames(await request('/events'), 3_000);
    expect(frames).toHaveLength(3_000);
    expect(frames.at(-1)?.id).toBe('c:3000');
  });

  it('disconnects a client that stops reading once its queue is full (then it can resume)', async () => {
    const src = source();
    const responses: ExpressResponse[] = [];
    const served = await serveApp((a) =>
      a.get('/events', (req, res) => {
        responses.push(res);
        return streamFrames(req, res, src);
      }),
    );
    const req = http.get(`${served.baseUrl}/events`);
    req.on('error', () => {});
    const [res] = (await once(req, 'response')) as [http.IncomingMessage];
    res.on('error', () => {});
    res.pause(); // never reads: the socket buffers fill, then write() returns false
    const pad = 'x'.repeat(64 * 1024);
    let published = 0;
    while (src.live() > 0 && published < 4_000) {
      for (let i = 0; i < 8; i++) src.publish(frame(++published, pad));
      await sleep(2);
    }
    expect(src.live()).toBe(0);
    // Disconnected after a bounded amount (socket buffers + 1 MiB), far below the 256 MB published.
    expect(published).toBeLessThan(4_000);
    // The server destroyed its side (a paused client socket does not read, so cannot see it).
    expect(responses[0]?.destroyed).toBe(true);
    req.destroy();
    const resumed = await readFrames(
      await served.request('/events', { headers: { 'last-event-id': `c:${published - 1}` } }),
      1,
    );
    expect(resumed.map((f) => f.id)).toEqual([`c:${published}`]);
  });
});

describe('validation, envelope and handle()', () => {
  const Body = z.strictObject({ text: z.string().min(1) });

  it('parseBody/parseParams → 400 validation_failed with body./params. paths, never values', async () => {
    const request = await app((a) => {
      a.post(
        '/v1/things/:thingId',
        handle(
          (req) => ({
            ...parseParams(req, z.object({ thingId: z.string().regex(/^thg_/) })),
            ...parseBody(req, Body),
          }),
          201,
        ),
      );
    });
    const ok = await request('/v1/things/thg_1', { method: 'POST', body: '{"text":"hi"}' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ thingId: 'thg_1', text: 'hi' });
    const bad = await request('/v1/things/thg_1', {
      method: 'POST',
      body: '{"text":"","secret":"hunter2"}',
    });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('content-type')).toContain('application/problem+json');
    const problem = (await bad.json()) as { type: string; errors: { path: string }[] };
    expect(problem.type).toBe('validation_failed');
    expect(problem.errors.map((e) => e.path).sort()).toEqual(['body', 'body.text']);
    expect(JSON.stringify(problem)).not.toContain('hunter2');
    const badParam = await request('/v1/things/zzz', { method: 'POST', body: '{"text":"hi"}' });
    expect(((await badParam.json()) as { errors: { path: string }[] }).errors).toEqual([
      expect.objectContaining({ path: 'params.thingId' }),
    ]);
    const notJson = await request('/v1/things/thg_1', { method: 'POST', body: '{' });
    expect(await notJson.json()).toMatchObject({ type: 'bad_request', status: 400 });
  });

  it('pageQueryOf + sendPage: the contract envelope (pageOf), limit 1-200 default 50', async () => {
    const ItemPage = pageOf(z.object({ cursor: z.string().optional(), limit: z.number() }));
    const request = await app((a) => {
      a.get('/v1/list', (req, res) => {
        const row = { ...pageQueryOf(req), secret: 'x' }; // not in the item schema: stripped
        sendPage(res, ItemPage, {
          data: [row],
          meta: { nextCursor: null, limit: row.limit, hasMore: false },
        });
      });
      a.get('/v1/broken', (_req, res) => {
        sendPage(res, ItemPage, { data: [{ limit: 'many' }] } as never);
      });
    });
    expect(await (await request('/v1/list?cursor=abc')).json()).toEqual({
      data: [{ cursor: 'abc', limit: 50 }],
      meta: { nextCursor: null, limit: 50, hasMore: false },
    });
    expect((await request('/v1/list?limit=500')).status).toBe(400);
    // A page that breaks its own contract is a server bug (500), not a client 400.
    const broken = await request('/v1/broken');
    expect(broken.status).toBe(500);
    expect(JSON.stringify(await broken.json())).not.toContain('many');
  });
});
