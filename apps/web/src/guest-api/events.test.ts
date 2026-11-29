import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth, initAuth } from '../auth/session';
import { frame, sse } from '../staff/api/fixtures.test-support';
import { conversationEvents, openConversationEventStream } from './events';

afterEach(() => {
  vi.unstubAllGlobals();
  initAuth(null);
});

describe('openConversationEventStream', () => {
  it('authenticates guest SSE with Bearer token and decodes chunked typed conversation frames', async () => {
    initAuth('verified-token');
    const raw = [
      ': ping\r\n\r\n',
      `id: 1\r\nevent: response.final\r\ndata: ${JSON.stringify(
        frame(
          'response.final',
          {
            sourceTurnId: 'trn_guest0001',
            runId: 'run_aaaaaaaa01',
            turnId: 'trn_aaaaaaaa01',
            text: 'We are checking.',
            language: 'en',
            cards: [],
            sourceIds: [],
          },
          '1',
        ),
      )}\r\n\r\n`,
    ].join('');
    const mid = Math.floor(raw.length / 2);
    const chunkedResponse = new Response(
      new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          controller.enqueue(enc.encode(raw.slice(0, mid)));
          controller.enqueue(enc.encode(raw.slice(mid)));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );

    const fetcher = vi.fn().mockResolvedValue(chunkedResponse);
    vi.stubGlobal('fetch', fetcher);

    const onLive = vi.fn();
    const onEvent = vi.fn();
    const ctl = new AbortController();
    const events = openConversationEventStream('cnv_aaaaaaaa01', {
      signal: ctl.signal,
      cursor: '0',
      onLive,
      onEvent,
    });

    const first = await events.next();
    expect(first.value).toMatchObject({
      id: '1',
      type: 'response.final',
      data: {
        sourceTurnId: 'trn_guest0001',
        turnId: 'trn_aaaaaaaa01',
        text: 'We are checking.',
      },
    });
    expect(onLive).toHaveBeenCalledWith(true);
    expect(onEvent).toHaveBeenCalledOnce();

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/v1/conversations/cnv_aaaaaaaa01/events');
    expect(url).not.toContain('verified-token');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer verified-token');
    expect(headers.get('Accept')).toBe('text/event-stream');
    expect(headers.get('Last-Event-ID')).toBe('0');
    expect(init.credentials).toBe('omit');

    ctl.abort();
    await events.return(undefined);
  });

  it('resumes with Last-Event-ID on reconnect and deduplicates replayed frame IDs', async () => {
    initAuth('verified-token');
    const frame1 = frame(
      'turn.accepted',
      {
        conversationId: 'cnv_aaaaaaaa01',
        turnId: 'trn_guest0001',
        revision: 1,
        duplicate: false,
        caseIds: [],
        problemIds: [],
      },
      '10',
    );
    const frame2 = frame(
      'response.final',
      {
        sourceTurnId: 'trn_guest0001',
        runId: 'run_aaaaaaaa01',
        turnId: 'trn_aaaaaaaa02',
        text: 'Checked.',
        language: 'en',
        cards: [],
        sourceIds: [],
      },
      '11',
    );

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(sse([frame1]))
      .mockResolvedValueOnce(sse([frame1, frame2]));
    vi.stubGlobal('fetch', fetcher);

    const ctl = new AbortController();
    const events = openConversationEventStream('cnv_aaaaaaaa01', {
      signal: ctl.signal,
      retryMs: 5,
    });

    const yielded1 = await events.next();
    expect(yielded1.value).toMatchObject({ id: '10', type: 'turn.accepted' });

    const yielded2 = await events.next();
    expect(yielded2.value).toMatchObject({
      id: '11',
      type: 'response.final',
      data: { text: 'Checked.' },
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstHeaders = new Headers((fetcher.mock.calls[0] as [string, RequestInit])[1].headers);
    const secondHeaders = new Headers((fetcher.mock.calls[1] as [string, RequestInit])[1].headers);
    expect(firstHeaders.get('Last-Event-ID')).toBeNull();
    expect(secondHeaders.get('Last-Event-ID')).toBe('10');

    ctl.abort();
    await events.return(undefined);
  });

  it('ends guest access on 401 stream authorization failure', async () => {
    initAuth('expired-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ type: 'guest_token_expired', status: 401, title: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
      ),
    );
    const events = conversationEvents('cnv_aaaaaaaa01', new AbortController().signal, vi.fn());
    await expect(events.next()).rejects.toMatchObject({ status: 401 });
    expect(getAuth()).toEqual({ token: null, problem: 'expired' });
  });
});
