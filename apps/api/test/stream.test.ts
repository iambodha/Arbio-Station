import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventBus, type StreamNotice } from '../src/stream/bus.js';
import {
  createTestApp,
  jsonRequest,
  ORIGIN,
  provision,
  signInWithTotp,
  type TestApp,
} from './helpers/app.js';
import { CASE_A } from './helpers/events.js';

/** Reads SSE frames from a response body until `predicate` matches one. */
const sseReader = (res: Response) => {
  const body = res.body;
  if (!body) throw new Error('no body');
  const r = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = false;
  const frames: { event: string; data: string; id?: string }[] = [];
  const pump = async (): Promise<boolean> => {
    const { value, done } = await r.read();
    if (done) {
      ended = true;
      return false;
    }
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const frame: { event: string; data: string; id?: string } = { event: 'message', data: '' };
      for (const line of raw.split('\n')) {
        if (line.startsWith('event: ')) frame.event = line.slice(7);
        if (line.startsWith('data: ')) frame.data += line.slice(6);
        if (line.startsWith('id: ')) frame.id = line.slice(4);
      }
      frames.push(frame);
      idx = buffer.indexOf('\n\n');
    }
    return true;
  };
  const next = async (predicate: (f: { event: string; data: string; id?: string }) => boolean) => {
    for (;;) {
      const found = frames.find(predicate);
      if (found) return found;
      if (!(await pump())) throw new Error('stream ended');
    }
  };
  /** Resolves true once the server closed the stream. */
  const closed = async () => {
    while (!ended) await pump();
    return true;
  };
  return { next, frames, closed, cancel: () => r.cancel() };
};

const notice = (seq: number, over: Partial<StreamNotice> = {}): StreamNotice => ({
  streamId: CASE_A,
  seq,
  type: 'PriorityChanged',
  occurredAt: new Date().toISOString(),
  resource: 'ticket',
  ticketId: CASE_A,
  conversationId: null,
  ...over,
});

describe('GET /stream (server-sent events)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp({ heartbeatMs: 50 });
  });
  afterEach(() => t.close());

  it('is staff only', async () => {
    const res = await t.app.request('/stream');
    expect(res.status).toBe(401);
  });

  it('delivers a published notice (resource, ticketId, conversationId), then heartbeats', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    const res = await t.app.request('/stream', { headers: { cookie, origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const sse = sseReader(res);
    await sse.next((f) => f.event === 'ready');
    const n = notice(7);
    t.deps.bus.publish(n);
    const frame = await sse.next((f) => f.event === 'event');
    expect(JSON.parse(frame.data)).toEqual(n);
    expect(frame.id).toBe(`${CASE_A}:7`);
    expect(await sse.next((f) => f.event === 'heartbeat')).toBeDefined();
    await sse.cancel();
    await new Promise((r) => setTimeout(r, 120));
    expect(t.deps.bus.subscriberCount()).toBe(0);
  });

  it('Last-Event-ID replays the missed notices; an unknown id gets reset', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    for (const seq of [1, 2, 3]) t.deps.bus.publish(notice(seq));
    const replay = await t.app.request('/stream', {
      headers: { cookie, origin: ORIGIN, 'last-event-id': `${CASE_A}:1` },
    });
    const sse = sseReader(replay);
    await sse.next((f) => f.event === 'event' && f.id === `${CASE_A}:3`);
    expect(sse.frames.filter((f) => f.event === 'event').map((f) => f.id)).toEqual([
      `${CASE_A}:2`,
      `${CASE_A}:3`,
    ]);
    await sse.cancel();

    const gone = await t.app.request('/stream', {
      headers: { cookie, origin: ORIGIN, 'last-event-id': 'cas-ffffffffffff:99' },
    });
    const reset = sseReader(gone);
    expect(await reset.next((f) => f.event === 'reset')).toBeDefined();
    await reset.cancel();
  });

  it('re-checks the session every heartbeat: a signed-out session gets the stream closed', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    const res = await t.app.request('/stream', { headers: { cookie, origin: ORIGIN } });
    const sse = sseReader(res);
    await sse.next((f) => f.event === 'ready');
    const out = await jsonRequest(t, 'POST', '/auth/sign-out', {}, cookie);
    expect(out.status).toBe(200);
    expect(await sse.closed()).toBe(true);
  });
});

describe('event bus', () => {
  it('rejects notices that carry anything but ids (no payloads, no personal data)', () => {
    const bus = createEventBus();
    expect(() => bus.publish({ ...notice(1), payload: { guestName: 'Sarah' } } as never)).toThrow();
  });

  it('isolates a failing subscriber and supports unsubscribe', () => {
    const bus = createEventBus();
    const seen: number[] = [];
    bus.subscribe(() => {
      throw new Error('broken');
    });
    const off = bus.subscribe((n) => seen.push(n.seq));
    bus.publish(notice(1));
    off();
    bus.publish(notice(2));
    expect(seen).toEqual([1]);
    expect(bus.subscriberCount()).toBe(1);
  });

  it('keeps a bounded replay window', () => {
    const bus = createEventBus({ maxNotices: 2 });
    for (const seq of [1, 2, 3]) bus.publish(notice(seq));
    expect(bus.since(`${CASE_A}:1`, Date.now())).toBeNull();
    expect(bus.since(`${CASE_A}:2`, Date.now())?.map((n) => n.seq)).toEqual([3]);
  });
});
