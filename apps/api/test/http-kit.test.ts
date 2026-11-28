import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createErrorHandler } from '../src/errors.js';
import {
  type FrameSource,
  handle,
  pageQueryOf,
  parseBody,
  parseParams,
  type StreamFrame,
  sendPage,
  streamFrames,
} from '../src/http/index.js';
import { silentLogger } from '../src/logging/logger.js';
import { DEFAULT_BODY_LIMITS, requestSizeLimit } from '../src/security/body-limit.js';
import { type Served, serve } from './helpers/http.js';

/** The shared helpers route modules use (apps/api/src/http): parse → service → map. */

const servers: Served[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const frame = (n: number): StreamFrame => ({
  id: `c:${n}`,
  type: 'case.updated',
  occurredAt: '2026-11-28T10:00:00.000Z',
  data: { n },
});

/** A tiny event source: an append-only log plus live listeners. */
const source = () => {
  const log: StreamFrame[] = [];
  const listeners = new Set<(f: StreamFrame) => void>();
  const src: FrameSource<StreamFrame> & { publish(f: StreamFrame): void; live(): number } = {
    replay: (cursor) => {
      const at = cursor ? log.findIndex((f) => f.id === cursor) : -1;
      return log.slice(at + 1);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    publish: (f) => {
      log.push(f);
      for (const fn of listeners) fn(f);
    },
    live: () => listeners.size,
  };
  return src;
};

const app = async (mount: (a: express.Express) => void) => {
  const a = express();
  a.use(requestSizeLimit(DEFAULT_BODY_LIMITS));
  mount(a);
  a.use(createErrorHandler(silentLogger));
  const served = await serve(a);
  servers.push(served);
  return served.request;
};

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
    await new Promise((r) => setTimeout(r, 50));
    expect(src.live()).toBe(0);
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

  it('pageQueryOf + sendPage: { data, nextCursor }, limit 1-200 default 50', async () => {
    const request = await app((a) => {
      a.get('/v1/list', (req, res) => {
        const page = pageQueryOf(req);
        sendPage(res, { data: [page], nextCursor: null });
      });
    });
    expect(await (await request('/v1/list?cursor=abc')).json()).toEqual({
      data: [{ cursor: 'abc', limit: 50 }],
      nextCursor: null,
    });
    expect((await request('/v1/list?limit=500')).status).toBe(400);
  });
});
