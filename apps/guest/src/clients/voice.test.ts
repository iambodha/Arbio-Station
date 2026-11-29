import type { ClientCommand, ServerEvent, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-protocol';
import { describe, expect, it } from 'vitest';
import { type StationEvent, StationSession, toVoiceLanguage } from './voice';

const TOKEN = 'guest.jwt.token-for-tests-only';
type Cb = { onEvent(e: ServerEvent): void; onState(s: string, n: number): void; onError(e: { code: string; message: string }): void };

function harness(res: { status: number; body?: unknown } | 'network') {
  const events: StationEvent[] = [];
  const posts: { url: string; body: unknown }[] = [];
  const sockets: { url: string; token: string; cb: Cb; sent: ClientCommand[] }[] = [];
  const session = new StationSession({
    guestToken: TOKEN,
    locale: 'it',
    onEvent: (e) => events.push(e),
    fetch: (async (url: string, init?: RequestInit) => {
      posts.push({ url, body: JSON.parse(String(init?.body)) });
      if (res === 'network') throw new TypeError('connection refused');
      return new Response(JSON.stringify(res.body ?? {}), { status: res.status });
    }) as typeof fetch,
    createSocket: (opts, cb) => {
      const s = { ...opts, cb: cb as Cb, sent: [] as ClientCommand[] };
      sockets.push(s);
      return { connect: () => {}, close: () => {}, isOpen: () => true, send: (c: ClientCommand) => (s.sent.push(c), true) };
    },
    media: {
      playback: { enqueue: () => 'queued' as never, cancelEpoch: () => {}, setModeEpoch: () => {}, unlock: async () => true, dispose: async () => {} },
      createMic: () => ({ start: async () => ({}) as MediaStream, stop: async () => {}, setMuted: () => {} }),
    },
  });
  return { session, events, posts, sockets };
}

const created = (configured = true) => ({
  session: { id: 'ses-1', providers: [{ id: 'gemini-voice', configured }] },
  tokens: { guest: 'guest-capability-token-123' },
});
const item = (over: Partial<TranscriptItem>): TranscriptItem => ({
  id: 'i1', sessionId: 'ses-1', participantId: 'p', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Hello', timestamp: '2026-11-28T10:00:00Z',
  sourceIds: [], revision: 1, delivery: 'generated', provider: 'gemini', modeEpoch: 0, final: true, ...over,
});
const snapshot = (transcript: TranscriptItem[]) => ({ id: 'ses-1', mode: 'ai', modeEpoch: 0, transcript }) as unknown as SessionSnapshot;
const statuses = (events: StationEvent[]) => events.flatMap((e) => (e.type === 'status' ? [e.status] : []));

describe('StationSession', () => {
  it('Italian maps to English in one place until the voice protocol has it', () => {
    expect(toVoiceLanguage('it')).toBe('en');
    expect(toVoiceLanguage('de')).toBe('de');
  });

  it('creates the session with the guest token only (no proxy hacks, no unit or operator fields)', async () => {
    const h = harness({ status: 201, body: created() });
    const started = h.session.start();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.posts).toEqual([{ url: 'http://localhost/voice/api/sessions', body: { guestToken: TOKEN, language: 'en' } }]);
    const sock = h.sockets[0]!;
    expect(sock.url).toBe('ws://localhost/voice/api/sessions/ses-1/socket');
    expect(sock.token).toBe('guest-capability-token-123');
    sock.cb.onEvent({ type: 'ready', role: 'guest', room: { provider: 'local' } });
    await started;
    expect(statuses(h.events).at(-1)).toEqual({ state: 'live' });
  });

  it('relays ticket proposals and sends the tap as ticket_proposal_answer', async () => {
    const h = harness({ status: 201, body: created() });
    const started = h.session.start();
    await new Promise((r) => setTimeout(r, 0));
    const sock = h.sockets[0]!;
    sock.cb.onEvent({ type: 'ready', role: 'guest', room: { provider: 'local' } });
    await started;
    const proposal = { id: 'prop-1', title: 't', summary: 's', category: 'other', status: 'awaiting_confirmation' as const, ticketId: null, retrying: false, updatedAt: 'x' };
    sock.cb.onEvent({ type: 'ticket_proposal', proposal });
    expect(h.events).toContainEqual({ type: 'proposal', proposal });
    expect(h.session.answerProposal('prop-1', true)).toBe(true);
    expect(sock.sent).toContainEqual({ type: 'ticket_proposal_answer', proposalId: 'prop-1', confirm: true });
  });

  it('shows only guest-visible transcript items and skips the echo of typed text', async () => {
    const h = harness({ status: 201, body: created() });
    const started = h.session.start();
    await new Promise((r) => setTimeout(r, 0));
    const sock = h.sockets[0]!;
    sock.cb.onEvent({ type: 'ready', role: 'guest', room: { provider: 'local' } });
    await started;
    sock.cb.onEvent({
      type: 'snapshot',
      session: snapshot([
        item({ id: 'a', text: 'Hi, I am Station.' }),
        item({ id: 'b', role: 'guest', kind: 'original', provider: 'typed', text: 'typed by guest' }),
        item({ id: 'c', role: 'arbio-station', recipient: 'human', text: 'note for staff' }),
        item({ id: 'd', role: 'human', kind: 'original', text: 'Lena here' }),
      ]),
    });
    const msgs = h.events.flatMap((e) => (e.type === 'message' ? [e.message] : []));
    expect(msgs.map((m) => [m.from, m.text])).toEqual([
      ['station', 'Hi, I am Station.'],
      ['team', 'Lena here'],
    ]);
  });

  it.each([
    [{ status: 201, body: created(false) }, 'no_voice'],
    [{ status: 401, body: { error: { code: 'UNAUTHENTICATED' } } }, 'auth'],
    [{ status: 503, body: {} }, 'server'],
    [{ status: 201, body: { nonsense: true } }, 'server'],
    ['network' as const, 'server'],
  ])('is honestly unavailable when the server says %j', async (res, reason) => {
    const h = harness(res);
    await h.session.start();
    expect(statuses(h.events).at(-1)).toEqual({ state: 'unavailable', reason });
    expect(h.sockets).toHaveLength(0);
    expect(h.session.sendText('hello')).toBe(false);
  });

  it('a rejected socket capability ends the session as unavailable', async () => {
    const h = harness({ status: 201, body: created() });
    const started = h.session.start();
    await new Promise((r) => setTimeout(r, 0));
    h.sockets[0]!.cb.onError({ code: 'socket-authorization', message: 'no' });
    await started;
    expect(statuses(h.events).at(-1)).toEqual({ state: 'unavailable', reason: 'auth' });
  });
});
