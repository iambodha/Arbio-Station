import { describe, expect, it } from 'vitest';
import { type StreamMessage, subscribeStream } from '../src/index.js';

const stream = (text: string) =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(text));
        c.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );

describe('subscribeStream', () => {
  it('reconnects with Last-Event-ID and passes reset through', async () => {
    const seen: StreamMessage[] = [];
    const headers: (string | null)[] = [];
    let calls = 0;
    const notice = {
      streamId: 'cas-000000000001',
      seq: 4,
      type: 'StatusChanged',
      occurredAt: '2026-11-28T10:00:00.000Z',
      resource: 'ticket',
      ticketId: 'cas-000000000001',
      conversationId: null,
    };
    const done = new Promise<void>((resolve) => {
      const stop = subscribeStream({
        baseUrl: 'http://api',
        fetch: async (_url, init) => {
          calls += 1;
          headers.push(new Headers(init?.headers).get('last-event-id'));
          if (calls === 1) {
            return stream(
              `event: ready\ndata: {"at":"x"}\n\nevent: event\nid: cas-000000000001:4\ndata: ${JSON.stringify(notice)}\n\n`,
            );
          }
          return stream('event: reset\ndata: {"at":"y"}\n\n');
        },
        onMessage: (m) => {
          seen.push(m);
          if (m.event === 'reset') {
            stop();
            resolve();
          }
        },
      });
    });
    await done;
    expect(headers).toEqual([null, 'cas-000000000001:4']);
    expect(seen.map((m) => m.event)).toEqual(['ready', 'event', 'reset']);
  }, 10_000);
});
