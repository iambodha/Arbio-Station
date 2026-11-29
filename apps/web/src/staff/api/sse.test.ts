import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentStreamEventSchema, ChangeNoticeFrameSchema } from '@arbio-station/contracts';
import { SseParser, stream } from './sse';
import { Http } from './http';
import { createApiClient } from './client';
import * as F from './fixtures.test-support';

afterEach(() => vi.useRealTimers());
const delta = (id: string, seq = 1) => F.frame('copilot.delta', { conversationId: F.turn.conversationId, turnId: F.turn.id, runId: F.runId, seq, delta: 'Hello' }, id);
const change = (id: string) => ({ id, eventId: id, type: 'change', occurredAt: F.at, resource: 'case', action: 'updated', data: { eventId: 'evt_00000001', eventType: 'case.updated', resource: 'case', action: 'updated', streamId: F.caseId, caseId: F.caseId, conversationId: null, incidentId: null } });

describe('fetch SSE framing and recovery', () => {
  it('handles arbitrary chunk boundaries, CRLF, comments, multiline data and retry hints', () => {
    const parser = new SseParser();
    const frames = [];
    for (const char of ': ping\r\nid: opaque:a\r\nevent: change\r\ndata: first\r\ndata: second\r\nretry: 2500\r\n\r\n') frames.push(...parser.push(char));
    expect(frames).toEqual([{ id: 'opaque:a', event: 'change', data: 'first\nsecond' }]);
    expect(parser.retry).toBe(2500);
  });
  it('reconnects with the last processed opaque cursor and skips replay duplicates', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(F.sse([delta('cursor:z')])).mockResolvedValueOnce(F.sse([delta('cursor:z'), delta('cursor:a', 2)]));
    const abort = new AbortController(); const onLive = vi.fn(); const onReconnect = vi.fn();
    const events = stream(new Http({ fetch: fetcher, retryMs: 1 }), 'streamCopilotEvents', AgentStreamEventSchema, { params: { caseId: F.caseId }, cursor: 'accept:1', signal: abort.signal, onLive, onReconnect });
    expect((await events.next()).value).toMatchObject({ id: 'cursor:z' });
    expect((await events.next()).value).toMatchObject({ id: 'cursor:a' });
    expect(new Headers(fetcher.mock.calls[0]![1].headers).get('Last-Event-ID')).toBe('accept:1');
    expect(new Headers(fetcher.mock.calls[1]![1].headers).get('Last-Event-ID')).toBe('cursor:z');
    expect(fetcher.mock.calls[1]![1].credentials).toBe('include');
    expect(onLive).toHaveBeenCalledWith('reconnecting'); expect(onLive).toHaveBeenCalledWith('live'); expect(onReconnect).toHaveBeenCalledOnce();
    abort.abort(); await events.return(undefined);
  });
  it('clears an expired cursor and invalidates snapshots before opening a fresh stream', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(F.json({ type: 'cursor_invalid', status: 400, title: 'Invalid cursor', requestId: 'request-0001' }, 400)).mockResolvedValueOnce(F.sse([delta('fresh:1')]));
    const abort = new AbortController(); const invalidate = vi.fn();
    const events = stream(new Http({ fetch: fetcher, retryMs: 1 }), 'streamCopilotEvents', AgentStreamEventSchema, { params: { caseId: F.caseId }, cursor: 'expired:1', signal: abort.signal, onReconnect: invalidate });
    expect((await events.next()).value).toMatchObject({ id: 'fresh:1' });
    expect(new Headers(fetcher.mock.calls[1]![1].headers).has('Last-Event-ID')).toBe(false); expect(invalidate).toHaveBeenCalled();
    abort.abort(); await events.return(undefined);
  });
  it('does not advance past a malformed envelope, and stops on auth or unavailable endpoints', async () => {
    for (const response of [F.sse([{ ...delta('bad:1'), eventId: 'wrong' }]), F.json({}, 401), F.json({}, 501)]) {
      const fetcher = vi.fn().mockResolvedValue(response); const abort = new AbortController();
      const events = stream(new Http({ fetch: fetcher, retryMs: 1 }), 'streamCopilotEvents', AgentStreamEventSchema, { params: { caseId: F.caseId }, signal: abort.signal });
      await expect(events.next()).rejects.toMatchObject({ status: response.status === 200 ? 502 : response.status });
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });
  it.each([400, 401, 403, 404, 409, 410, 422, 501])('surfaces terminal HTTP %s once through the subscriber Problem callback', async status => {
    const fetcher = vi.fn().mockImplementation(async () => F.json({ type: 'bad_request', status, title: 'Stream refused', requestId: 'request-0001' }, status));
    const client = createApiClient({ fetch: fetcher, retryMs: 1 });
    const onProblem = vi.fn();
    const off = client.subscribe(() => {}, undefined, onProblem);
    await vi.waitFor(() => expect(onProblem).toHaveBeenCalledWith(expect.objectContaining({ status, type: 'bad_request' })));
    expect(fetcher).toHaveBeenCalledOnce();
    off(); client.dispose?.();
  });
  it.each([408, 429, 500, 502, 503, 504, 0])('retries transient %s with capped exponential backoff and retains the cursor', async status => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockImplementation(async () => { if (!status) throw new TypeError('Network unavailable'); return F.json({}, status); });
    const abort = new AbortController();
    const events = stream(new Http({ fetch: fetcher, retryMs: 1000, staleMs: 1_000_000 }), 'streamCopilotEvents', AgentStreamEventSchema, { params: { caseId: F.caseId }, cursor: 'resume:1', signal: abort.signal });
    const pending = events.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999); expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999); expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(3);
    for (const delay of [4000, 8000, 16000, 30000, 30000]) {
      const before = fetcher.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1); expect(fetcher).toHaveBeenCalledTimes(before);
      await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(before + 1);
    }
    expect(new Headers(fetcher.mock.calls.at(-1)![1].headers).get('Last-Event-ID')).toBe('resume:1');
    abort.abort(); await pending;
  });
  it('marks a silent connection stale and aborts reads at the heartbeat deadline', async () => {
    vi.useFakeTimers();
    const states = vi.fn();
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({ start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new Error('Aborted')), { once: true });
    } }), { headers: { 'Content-Type': 'text/event-stream' } }));
    const abort = new AbortController();
    const events = stream(new Http({ fetch: fetcher, staleMs: 100, retryMs: 10 }), 'streamCopilotEvents', AgentStreamEventSchema, { params: { caseId: F.caseId }, signal: abort.signal, onLive: states });
    const pending = events.next();
    await vi.advanceTimersByTimeAsync(101);
    expect(states).toHaveBeenCalledWith('stale');
    abort.abort(); await vi.advanceTimersByTimeAsync(1); await pending;
  });
  it('shares one firehose, unsubscribes both callbacks, and closes when the last subscriber leaves', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({ start(controller) {
      const f = change('staff:1');
      ChangeNoticeFrameSchema.parse(f);
      controller.enqueue(new TextEncoder().encode(`id: ${f.id}\nevent: change\ndata: ${JSON.stringify(f)}\n\n`));
      init?.signal?.addEventListener('abort', () => controller.error(new Error('Aborted')), { once: true });
    } }), { headers: { 'Content-Type': 'text/event-stream' } }));
    const client = createApiClient({ fetch: fetcher });
    const one = vi.fn(); const two = vi.fn(); const liveOne = vi.fn();
    const offOne = client.subscribe(one, liveOne); const offTwo = client.subscribe(two);
    await vi.waitFor(() => expect(two).toHaveBeenCalledWith({ type: 'case.updated', caseId: F.caseId }));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toBe('/v1/events');
    offOne(); const before = liveOne.mock.calls.length; offTwo();
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    await Promise.resolve(); expect(liveOne.mock.calls).toHaveLength(before);
    client.dispose?.();
  });
  it('uses the case domain-event endpoint and invalidates only the requested workspace', async () => {
    const event = { ...F.frame('case.updated', { caseId: F.caseId, changed: ['title'] }, 'evt_00000001'), schemaVersion: 1,
      tenantId: F.me.tenant.id, streamId: F.caseId, seq: 1, actor: F.actor, correlationId: 'request-0001', causationId: null };
    const fetcher = vi.fn().mockResolvedValue(F.sse([F.frame('case.updated', event, 'case:1')]));
    const client = createApiClient({ fetch: fetcher, retryMs: 5000 }); const on = vi.fn();
    const off = client.subscribeCase!(F.caseId, on);
    await vi.waitFor(() => expect(on).toHaveBeenCalledWith({ type: 'case.updated', caseId: F.caseId }));
    expect(String(fetcher.mock.calls[0]![0])).toBe(`/v1/cases/${F.caseId}/events`);
    off(); client.dispose?.();
  });
  it('marks the connection live immediately on 200 OK even before the first domain frame arrives', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({ start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new Error('Aborted')), { once: true });
    } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    const client = createApiClient({ fetch: fetcher });
    const onLive = vi.fn();
    const off = client.subscribe(() => {}, onLive);
    await vi.waitFor(() => expect(onLive).toHaveBeenLastCalledWith('live'));
    off(); client.dispose?.();
  });
  it('reports a 501 stream endpoint explicitly instead of just a generic stale badge', async () => {
    const client = createApiClient({ fetch: vi.fn().mockResolvedValue(F.json({ type: 'not_implemented', status: 501, title: 'Not implemented', requestId: 'request-0001' }, 501)) });
    const onProblem = vi.fn(); const onLive = vi.fn();
    const off = client.subscribe(() => {}, onLive, onProblem);
    await vi.waitFor(() => expect(onProblem).toHaveBeenCalledWith(expect.objectContaining({ status: 501, title: 'Endpoint not implemented yet' })));
    expect(onLive).toHaveBeenCalledWith('stale'); off(); client.dispose?.();
  });
});
