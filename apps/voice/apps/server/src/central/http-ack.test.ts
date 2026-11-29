import { describe, expect, it, vi } from 'vitest';
import { createCentralApi, DEFAULT_CENTRAL_TIMEOUT_MS } from './client';
import { CentralRelay } from './relay';

// Exercise the real HTTP adapter and relay together, with a delayed durable ACK.
describe('central turn HTTP acknowledgement boundary', () => {
  it('retries the same original multi-intent turn and says received only after 202', async () => {
    const attempts: Array<{ id: string | null; body: string }> = [];
    const spoken: string[] = [];
    let release!: (response: Response) => void;
    const accepted = new Promise<Response>(resolve => { release = resolve; });
    const api = createCentralApi({ baseUrl: 'http://central.test', fetch: async (url, init) => {
      if (String(url).endsWith('/turns')) {
        attempts.push({ id: new Headers(init?.headers).get('idempotency-key'), body: String(init?.body) });
        return attempts.length < 3 ? new Response('{}', { status: 503 }) : accepted;
      }
      if (String(url).endsWith('/events')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      if (String(url).endsWith('/end')) return new Response('{}', { status: 200 });
      return Response.json({ conversation: { id: 'cnv-test' }, eventsCursor: '0' }, { status: 201 });
    } });
    const relay = new CentralRelay({ api, speaker: { say: (_session, text) => spoken.push(text) },
      retryDelaysMs: [0, 0], sleep: async () => {}, newTurnId: () => 'trn-stable' });
    await relay.attach('sess', 'guest-token', { language: 'en' });
    const text = "the heating in my apartment is not working and it's freezing; the lock also fails";
    const pending = relay.guestTurn('sess', { text, language: 'en' });
    await vi.waitFor(() => expect(attempts).toHaveLength(3));
    expect(spoken.join(' ')).not.toMatch(/received|reviewing/);
    expect(attempts[0]).toEqual(attempts[1]);
    expect(attempts[1]).toEqual(attempts[2]);
    expect(JSON.parse(attempts[0]!.body).text.original).toBe(text);
    expect(attempts.every(attempt => attempt.id === 'trn-stable:1')).toBe(true);
    release(Response.json({ accepted: true, conversationId: 'cnv-test', turnId: 'trn-stable', revision: 1,
      duplicate: true, runId: 'run-1', caseIds: ['case-1'], problemIds: ['problem-1'], nextCursor: '2',
      acknowledgement: { text: "I've received your message; the team is reviewing it.", language: 'en' }
    }, { status: 202 }));
    await pending;
    expect(spoken.at(-1)).toBe("I've received your message; the team is reviewing it.");
    await relay.shutdown();
  });

  it('refuses an HTTP 200 as a durable turn acknowledgement and uses a 45s default timeout', async () => {
    expect(DEFAULT_CENTRAL_TIMEOUT_MS).toBe(45_000);
    const api = createCentralApi({ baseUrl: 'http://central.test', fetch: async () => Response.json({ accepted: true }) });
    await expect(api.submitTurn('guest-token', 'cnv-test', {
      schemaVersion: 1, turnId: 'trn-1', revision: 1, speaker: 'guest',
      text: { original: 'heating failed', language: 'en' }, final: true, observedAt: new Date().toISOString()
    })).rejects.toMatchObject({ status: 200, retryable: false });
  });
});
