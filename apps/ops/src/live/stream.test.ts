import { describe, expect, it, vi } from 'vitest';
import type { StreamNotice } from '@arbio-station/api-client';
import { createStreamHub, type StreamState } from './stream';

const enc = new TextEncoder();
const frame = (event: string, data: unknown, id?: string) => `${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const notice = (seq: number, ticketId = 't1'): StreamNotice => ({ streamId: 's', seq, type: 'StatusChanged', occurredAt: '2026-11-28T09:00:00Z', resource: 'ticket', ticketId, conversationId: null });

/** Each fetch gets the next scripted connection: frames, then either end (drop) or stay open. */
function scripted(conns: { status?: number; frames?: string[]; stayOpen?: boolean }[]) {
  const seen: { headers: Record<string, string> }[] = [];
  let i = 0;
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    seen.push({ headers: { ...(init?.headers as Record<string, string>) } });
    const c = conns[Math.min(i++, conns.length - 1)] ?? { stayOpen: true };
    if (c.status && c.status !== 200) return new Response('', { status: c.status });
    const body = new ReadableStream<Uint8Array>({
      start(ctl) {
        for (const f of c.frames ?? []) ctl.enqueue(enc.encode(f));
        if (!c.stayOpen) ctl.close();
        init?.signal?.addEventListener('abort', () => {
          try {
            ctl.error(new Error('aborted'));
          } catch {
            // closed
          }
        });
      },
    });
    return new Response(body, { status: 200 });
  });
  return { fetch, seen };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (cond: () => boolean) => {
  for (let k = 0; k < 200 && !cond(); k++) await tick();
};

describe('createStreamHub', () => {
  it('opens one connection, goes live on ready and hands out notices', async () => {
    const { fetch } = scripted([{ frames: [frame('ready', { at: 'x' }), frame('event', notice(1), 's:1'), frame('heartbeat', { at: 'x' })], stayOpen: true }]);
    const hub = createStreamHub({ baseUrl: '/api', fetch, sleep: async () => undefined });
    const states: StreamState[] = [];
    const got: StreamNotice[] = [];
    hub.onState((s) => states.push(s));
    hub.onNotice((n) => got.push(n));
    hub.start();
    hub.start(); // idempotent
    await until(() => got.length === 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/stream');
    expect(states).toEqual(['connecting', 'live']);
    expect(got[0]?.ticketId).toBe('t1');
    hub.stop();
    expect(hub.state()).toBe('offline');
  });

  it('reconnects with Last-Event-ID so the server can replay what was missed', async () => {
    const { fetch, seen } = scripted([
      { frames: [frame('ready', { at: 'x' }), frame('event', notice(1), 's:1'), frame('event', notice(2), 's:2')] },
      { frames: [frame('ready', { at: 'x' }), frame('event', notice(3), 's:3')], stayOpen: true },
    ]);
    const hub = createStreamHub({ baseUrl: '/api', fetch, sleep: async () => undefined });
    const resets = vi.fn();
    const got: number[] = [];
    hub.onReset(resets);
    hub.onNotice((n) => got.push(n.seq));
    hub.start();
    await until(() => got.length === 3);
    expect(seen[0]?.headers['last-event-id']).toBeUndefined();
    expect(seen[1]?.headers['last-event-id']).toBe('s:2');
    expect(resets).not.toHaveBeenCalled();
    hub.stop();
  });

  it('a server reset asks every screen to refetch once', async () => {
    const { fetch } = scripted([{ frames: [frame('ready', { at: 'x' }), frame('reset', { at: 'x' })], stayOpen: true }]);
    const hub = createStreamHub({ baseUrl: '/api', fetch, sleep: async () => undefined });
    const resets = vi.fn();
    hub.onReset(resets);
    hub.start();
    await until(() => resets.mock.calls.length > 0);
    expect(resets).toHaveBeenCalledTimes(1);
    hub.stop();
  });

  it('a reconnect without any event id refetches once (nothing to replay from)', async () => {
    const { fetch } = scripted([{ frames: [frame('ready', { at: 'x' })] }, { frames: [frame('ready', { at: 'x' })], stayOpen: true }]);
    const hub = createStreamHub({ baseUrl: '/api', fetch, sleep: async () => undefined });
    const resets = vi.fn();
    const states: StreamState[] = [];
    hub.onReset(resets);
    hub.onState((s) => states.push(s));
    hub.start();
    await until(() => resets.mock.calls.length > 0);
    expect(resets).toHaveBeenCalledTimes(1);
    expect(states).toContain('reconnecting');
    hub.stop();
  });

  it('401 stops the stream and reports the lost session', async () => {
    const { fetch } = scripted([{ status: 401 }]);
    const onUnauthorized = vi.fn();
    const hub = createStreamHub({ baseUrl: '/api', fetch, onUnauthorized, sleep: async () => undefined });
    hub.start();
    await until(() => onUnauthorized.mock.calls.length > 0);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(hub.state()).toBe('offline');
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('backs off between failed attempts', async () => {
    const { fetch } = scripted([{ status: 503 }, { status: 503 }, { frames: [frame('ready', { at: 'x' })], stayOpen: true }]);
    const delays: number[] = [];
    const hub = createStreamHub({ baseUrl: '/api', fetch, backoffMs: 100, sleep: async (ms) => void delays.push(ms) });
    hub.start();
    await until(() => hub.state() === 'live');
    expect(delays).toEqual([100, 200]);
    hub.stop();
  });
});
