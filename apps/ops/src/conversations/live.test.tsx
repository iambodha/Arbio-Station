// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationSummary } from '@arbio-station/api-client';
import type { SessionSnapshot } from '@arbio-station/voice-protocol';
import { joinAsOperator, VoiceJoinError } from '../live/join';
import { apiError, fakeApi, signedIn } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';

/** TEST DOUBLE: a WebSocket the test drives (server frames in, client frames recorded). */
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((c: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  server(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const summary = (o: Partial<ConversationSummary> = {}): ConversationSummary => ({
  conversationId: 'cnv-1',
  channel: 'voice',
  status: 'active',
  reservationId: 'rsv-1',
  unitId: 'unit-1',
  guestName: 'Lena Kraus',
  language: 'de',
  startedAt: '2026-11-28T08:55:00Z',
  endedAt: null,
  summary: null,
  ticketIds: ['cas-000000000001'],
  handledBy: { kind: 'ai' },
  ...o,
});

const snapshot = (o: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  id: 'vs-1',
  unitId: 'unit-1',
  createdAt: '2026-11-28T08:55:00Z',
  status: 'active',
  mode: 'ai',
  modeEpoch: 0,
  version: 1,
  language: 'de',
  humanLanguage: 'en',
  transport: 'local',
  participants: [{ id: 'p-g', role: 'guest', language: 'de', joinedAt: '2026-11-28T08:55:00Z', muted: false }],
  transcript: [
    { id: 'i1', sessionId: 'vs-1', participantId: 'p-g', role: 'guest', kind: 'original', language: 'de', text: 'Die Heizung ist kalt.', timestamp: '2026-11-28T08:55:05Z', sourceIds: [], revision: 0, delivery: 'received', provider: 'stt', modeEpoch: 0, final: true },
    { id: 'i2', sessionId: 'vs-1', participantId: 'station', role: 'arbio-station', kind: 'assistant', language: 'de', text: 'Das tut mir leid.', timestamp: '2026-11-28T08:55:08Z', sourceIds: [], revision: 0, delivery: 'generated', provider: 'gemini', modeEpoch: 0, final: true },
  ],
  cards: [],
  gaps: [],
  providers: [],
  demo: false,
  ...o,
});

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

describe('join flow (unit)', () => {
  it('API grant → voice operator token for that session', async () => {
    const joinConversation = vi.fn(async () => ({ conversationId: 'cnv-1', voiceSessionId: 'vs-1', grant: 'g.r.ant', expiresAt: '2026-11-28T09:10:00Z' }));
    const f = vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => new Response(JSON.stringify({ operatorToken: 'op-token-0123456789', expiresAt: '2026-11-28T09:10:00Z' }), { status: 200 }));
    const access = await joinAsOperator('cnv-1', { client: { joinConversation }, fetch: f });
    expect(joinConversation).toHaveBeenCalledWith('cnv-1');
    expect(f.mock.calls[0]?.[0]).toBe('/voice/api/sessions/vs-1/operator');
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({ grant: 'g.r.ant' });
    expect(access).toMatchObject({ voiceSessionId: 'vs-1', operatorToken: 'op-token-0123456789', speakerToken: null });
  });

  it('a refused grant is an error with the status', async () => {
    const joinConversation = vi.fn(async () => ({ conversationId: 'cnv-1', voiceSessionId: 'vs-1', grant: 'g', expiresAt: '2026-11-28T09:10:00Z' }));
    const f = vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
    await expect(joinAsOperator('cnv-1', { client: { joinConversation }, fetch: f })).rejects.toBeInstanceOf(VoiceJoinError);
  });
});

describe('live conversations', () => {
  it('lists active conversations and follows the stream', async () => {
    const api = fakeApi();
    signedIn(api);
    let data = [summary()];
    api.on('GET', '/conversations', (c) => {
      expect(c.query.get('active')).toBe('true');
      return { body: { data, meta: { nextCursor: null, total: data.length } } };
    });
    api.on('GET', '/conversations/cnv-1', () => ({ body: { ...summary({ handledBy: { kind: 'staff', staffId: 'stf-max', name: 'Max Roth' } }), turns: [], recordingUrl: null } }));
    renderApp('/live', api);
    expect(await screen.findByText('Lena Kraus')).toBeTruthy();
    expect(screen.getByText('Station is answering')).toBeTruthy();
    await api.streamOpen();
    act(() => api.notice({ resource: 'conversation', type: 'ConversationUpdated', conversationId: 'cnv-1' }));
    expect(await screen.findByText('Max Roth took over')).toBeTruthy();
    expect(api.called('GET', '/conversations')).toHaveLength(1);
    data = [summary(), summary({ conversationId: 'cnv-2', guestName: 'Tom Weber' })];
    act(() => api.notice({ resource: 'conversation', type: 'ConversationStarted', conversationId: 'cnv-2', seq: 2 }));
    expect(await screen.findByText('Tom Weber')).toBeTruthy();
  });

  it('watch → live transcript → take over → hand back', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/conversations/cnv-1', { body: { ...summary(), turns: [], recordingUrl: null } });
    api.on('POST', '/conversations/cnv-1/join', { body: { conversationId: 'cnv-1', voiceSessionId: 'vs-1', grant: 'g.r.ant', expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    api.on('POST', '/voice/api/sessions/vs-1/operator', (c) => {
      expect(c.body).toEqual({ grant: 'g.r.ant' });
      return { body: { operatorToken: 'op-token-0123456789', expiresAt: new Date(Date.now() + 600_000).toISOString() } };
    });
    renderApp('/live/cnv-1', api);
    await waitFor(() => expect(FakeSocket.all).toHaveLength(1));
    const ws = FakeSocket.all[0] as FakeSocket;
    expect(ws.url).toBe('ws://localhost:3000/voice/api/sessions/vs-1/socket');
    await waitFor(() => expect(ws.sent[0]).toEqual({ type: 'authenticate', token: 'op-token-0123456789' }));
    act(() => {
      ws.server({ type: 'ready', role: 'operator', room: { provider: 'local' } });
      ws.server({ type: 'snapshot', session: snapshot() });
    });
    const captions = await screen.findByRole('list', { name: 'Live captions' });
    expect(within(captions).getByText('Die Heizung ist kalt.')).toBeTruthy();
    expect(screen.getByText('Now: Station (AI)')).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Take over (translated)' }));
    expect(ws.sent.at(-1)).toEqual({ type: 'mode', mode: 'translated' });
    act(() => ws.server({ type: 'snapshot', session: snapshot({ mode: 'translated', modeEpoch: 1, version: 2 }) }));
    expect(await screen.findByText('Now: You, translated')).toBeTruthy();
    // No speaking seat from the voice server: say so honestly.
    expect(screen.getByText(/Speaking is not available/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Hand back to Station' }));
    expect(ws.sent.at(-1)).toEqual({ type: 'mode', mode: 'ai' });
  });

  it('an ended conversation shows the stored transcript', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/conversations/cnv-1', {
      body: { ...summary({ status: 'ended', endedAt: '2026-11-28T09:00:00Z' }), recordingUrl: null, turns: [{ id: 't1', at: '2026-11-28T08:56:00Z', speaker: 'guest', speakerName: null, text: 'Thanks, bye.', originalText: null, language: 'en' }] },
    });
    renderApp('/live/cnv-1', api);
    expect(await screen.findByText('Thanks, bye.')).toBeTruthy();
    expect(api.called('POST', '/conversations/cnv-1/join')).toHaveLength(0);
  });

  it('a voice server that refuses the grant is an error with a retry', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/conversations/cnv-1', { body: { ...summary(), turns: [], recordingUrl: null } });
    api.on('POST', '/conversations/cnv-1/join', apiError(503, 'UPSTREAM_UNAVAILABLE'));
    renderApp('/live/cnv-1', api);
    expect(await screen.findByText('A connected service is not available right now.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
