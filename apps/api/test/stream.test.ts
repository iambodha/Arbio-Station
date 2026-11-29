import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCaseEventStore } from '../src/store/postgres-event-store.js';
import { createEventBus, publishAppended, type StreamNotice } from '../src/stream/bus.js';
import { createTestApp, ORIGIN, provision, signInWithTotp, type TestApp } from './helpers/app.js';
import { CASE_A, notes } from './helpers/events.js';

/** Reads SSE frames from a response body until `predicate` matches one. */
const reader = (res: Response) => {
  const body = res.body;
  if (!body) throw new Error('no body');
  const r = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: { event: string; data: string; id?: string }[] = [];
  const next = async (predicate: (f: { event: string; data: string }) => boolean) => {
    for (;;) {
      const found = frames.find(predicate);
      if (found) return found;
      const { value, done } = await r.read();
      if (done) throw new Error('stream ended');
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
    }
  };
  return { next, cancel: () => r.cancel() };
};

describe('GET /stream (server-sent events)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp({ heartbeatMs: 50, maxStreamConnections: 2 });
  });
  afterEach(() => t.close());

  it('is staff only', async () => {
    const res = await t.request('/stream');
    expect(res.status).toBe(401);
  });

  it('caps concurrent staff streams', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    const open = () => t.request('/stream', { headers: { cookie, origin: ORIGIN } });
    const first = await open();
    const second = await open();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const third = await open();
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBe('5');
    await Promise.all([first.body?.cancel(), second.body?.cancel()]);
  });

  it('delivers a published event to a connected client, then heartbeats', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    const res = await t.request('/stream', { headers: { cookie, origin: ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const sse = reader(res);
    await sse.next((f) => f.event === 'ready');

    const notice: StreamNotice = {
      streamId: CASE_A,
      seq: 7,
      type: 'PriorityChanged',
      occurredAt: '2026-11-28T14:20:00.000Z',
    };
    t.deps.bus.publish(notice);
    const frame = await sse.next((f) => f.event === 'event');
    expect(JSON.parse(frame.data)).toEqual(notice);
    expect(await sse.next((f) => f.event === 'heartbeat')).toBeDefined();

    await sse.cancel();
    await new Promise((r) => setTimeout(r, 120));
    expect(t.deps.bus.subscriberCount()).toBe(0);
  });

  it('events appended to the store reach the stream (ids only, no payload)', async () => {
    const cookie = await signInWithTotp(t, await provision(t));
    const store = createCaseEventStore(t.deps.db, { onAppended: publishAppended(t.deps.bus) });
    const res = await t.request('/stream', { headers: { cookie, origin: ORIGIN } });
    const sse = reader(res);
    await sse.next((f) => f.event === 'ready');
    await store.append(CASE_A, 0, notes(CASE_A, 1, 1));
    const frame = await sse.next((f) => f.event === 'event');
    const data = JSON.parse(frame.data);
    expect(Object.keys(data).sort()).toEqual(['occurredAt', 'seq', 'streamId', 'type']);
    expect(frame.data).not.toContain('note 1');
    await sse.cancel();
  });

  it('enforces per-staff concurrent stream cap independently of other staff', async () => {
    const local = await createTestApp({
      heartbeatMs: 50,
      maxStreamConnections: 5,
      maxStreamConnectionsPerStaff: 1,
    });
    try {
      const cookieA = await signInWithTotp(local, await provision(local));
      const cookieB = await signInWithTotp(local, await provision(local));
      const openAs = (cookie: string) =>
        local.request('/stream', { headers: { cookie, origin: ORIGIN } });

      const a1 = await openAs(cookieA);
      expect(a1.status).toBe(200);
      const a2 = await openAs(cookieA);
      expect(a2.status).toBe(429);
      expect(a2.headers.get('retry-after')).toBe('5');

      const b1 = await openAs(cookieB);
      expect(b1.status).toBe(200);

      await a1.body?.cancel();
      await new Promise((r) => setTimeout(r, 80));
      const a3 = await openAs(cookieA);
      expect(a3.status).toBe(200);

      await Promise.all([a3.body?.cancel(), b1.body?.cancel()]);
    } finally {
      await local.close();
    }
  });

  it('closes streams automatically after maxStreamDurationMs', async () => {
    const local = await createTestApp({ heartbeatMs: 50, maxStreamDurationMs: 80 });
    try {
      const cookie = await signInWithTotp(local, await provision(local));
      const res = await local.request('/stream', { headers: { cookie, origin: ORIGIN } });
      expect(res.status).toBe(200);
      const bodyReader = res.body?.getReader();
      if (!bodyReader) throw new Error('no body');
      const started = Date.now();
      for (;;) {
        const { done } = await bodyReader.read();
        if (done) break;
        if (Date.now() - started > 2000) throw new Error('stream did not close at maxDurationMs');
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(local.deps.bus.subscriberCount()).toBe(0);
    } finally {
      await local.close();
    }
  });
});

describe('event bus', () => {
  it('rejects notices that carry anything but ids (no payloads, no personal data)', () => {
    const bus = createEventBus();
    const notice = {
      streamId: CASE_A,
      seq: 1,
      type: 'GuestNotified',
      occurredAt: '2026-11-28T10:00:00.000Z',
      payload: { guestName: 'Sarah' },
    };
    expect(() => bus.publish(notice)).toThrow();
  });

  it('isolates a failing subscriber and supports unsubscribe', () => {
    const bus = createEventBus();
    const seen: number[] = [];
    bus.subscribe(() => {
      throw new Error('broken');
    });
    const off = bus.subscribe((n) => seen.push(n.seq));
    const n = { streamId: 's', seq: 1, type: 'X', occurredAt: '2026-11-28T10:00:00.000Z' };
    bus.publish(n);
    off();
    bus.publish({ ...n, seq: 2 });
    expect(seen).toEqual([1]);
    expect(bus.subscriberCount()).toBe(1);
  });
});
