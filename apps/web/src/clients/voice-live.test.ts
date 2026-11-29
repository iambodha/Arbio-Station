import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientCommand, ServerEvent } from '@arbio-station/voice-contracts';
import type { SocketClientCallbacks } from '../../../voice/apps/web/src/lib/wsClient';
import { createVoiceClient, type ChatMessage } from './voice';

const socketState = vi.hoisted(() => ({
  instances: [] as Array<{ callbacks: SocketClientCallbacks; sent: ClientCommand[]; canSend: boolean; closed: boolean }>,
}));

vi.mock('../../../voice/apps/web/src/lib/wsClient', () => ({
  ArbioStationSocketClient: class {
    state: (typeof socketState.instances)[number];
    constructor(_options: unknown, callbacks: SocketClientCallbacks) {
      this.state = { callbacks, sent: [], canSend: true, closed: false };
      socketState.instances.push(this.state);
    }
    connect() {
      this.state.callbacks.onEvent({ type: 'ready', role: 'guest', room: {} } as ServerEvent);
    }
    send(command: ClientCommand) {
      if (!this.state.canSend || this.state.closed) return false;
      this.state.sent.push(command);
      return true;
    }
    close() { this.state.closed = true; }
  },
}));

vi.mock('../../../voice/apps/web/src/media/playback', () => ({
  PlaybackController: class {
    setModeEpoch() {}
    unlock() { return Promise.resolve(true); }
    dispose() { return Promise.resolve(); }
    enqueue() {}
    cancelEpoch() {}
  },
}));

const options = { locale: 'it', unitId: 'unit-test', reservationId: 'stay-test' } as const;
const typedSession = () => new Response(JSON.stringify({
  session: { id: 'voice-test', modeEpoch: 0, mode: 'ai', transcript: [], providers: [{ id: 'gemini-voice', configured: false }] },
  tokens: { guest: 'test-session-capability' }, links: { guest: '/guest' },
}), { status: 201 });

beforeEach(() => {
  socketState.instances.length = 0;
  vi.stubGlobal('sessionStorage', { getItem: () => 'test-guest-token-for-central' });
  vi.stubGlobal('location', { origin: 'http://localhost:5173', protocol: 'http:', host: 'localhost:5173' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('verified guest Station transport', () => {
  it('reports unavailable for a missing guest token unless a demo was explicitly requested', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const notices = vi.fn();
    const client = createVoiceClient(notices);
    const messages: ChatMessage[] = [];
    client.onMessage(message => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    expect(client.available).toBe(false);
    expect(client.live).toBe(false);
    expect(notices).toHaveBeenCalledExactlyOnceWith('centralUnavailable');
    expect(fetcher).not.toHaveBeenCalled();
    client.sendText('the heating is broken');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages).toHaveLength(2);
    expect(messages.every(message => message.from === 'system')).toBe(true);
    await client.stop();
  });

  it('passes Italian through and sends typed turns to central without a Gemini key', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => typedSession());
    vi.stubGlobal('fetch', fetcher);
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage(message => messages.push(message));
    await client.start(options);
    expect(client.live).toBe(true);
    expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toMatchObject({
      language: 'it', guestToken: 'test-guest-token-for-central',
    });
    client.sendText('Il riscaldamento non funziona');
    expect(socketState.instances[0]!.sent).toEqual([
      { type: 'text', text: 'Il riscaldamento non funziona', language: 'it' },
    ]);
    client.setLanguage('fr');
    client.sendText('Il fait froid');
    expect(socketState.instances[0]!.sent.at(-1)).toMatchObject({ language: 'fr' });
    expect(messages).toEqual([]);
    await client.stop();
  });

  it.each(['network', 'central-503'] as const)('keeps queued guest text out of the mock on %s failure', async failure => {
    vi.useFakeTimers();
    // An explicit demo flag never overrides an authenticated guest conversation.
    vi.stubGlobal('location', { search: '?demo=1', origin: 'http://localhost:5173', protocol: 'http:', host: 'localhost:5173' });
    vi.stubGlobal('fetch', () => failure === 'network'
      ? Promise.reject(new TypeError('connection refused'))
      : Promise.resolve(new Response('{}', { status: 503 })));
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage(message => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    expect(client.live).toBe(false);
    expect(client.available).toBe(false);
    expect(messages[0]).toMatchObject({ from: 'system', final: true });
    expect(messages[0]!.text).toMatch(/unavailable.*not being sent/i);
    client.sendText('Where is the heater?');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages).toHaveLength(2);
    expect(messages.every(message => message.from === 'system')).toBe(true);
    expect(socketState.instances).toEqual([]);
    await client.stop();
  });

  it('reports a lost linked session honestly and never sends later turns to the mock', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => typedSession());
    const legacyNotice = vi.fn();
    const client = createVoiceClient(legacyNotice);
    const messages: ChatMessage[] = [];
    client.onMessage(message => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    const socket = socketState.instances[0]!;
    client.sendText('the heating is broken');
    socket.callbacks.onState('closed', 0);
    expect(client.live).toBe(false);
    expect(socket.closed).toBe(true);
    expect(messages).toEqual([expect.objectContaining({ from: 'system', text: expect.stringMatching(/unavailable/i) })]);
    expect(legacyNotice).toHaveBeenCalledExactlyOnceWith('centralUnavailable');
    expect(client.available).toBe(false);
    client.sendText('When is the technician coming?');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(socket.sent).toHaveLength(1);
    expect(messages).toHaveLength(2);
    expect(messages.every(message => message.from === 'system')).toBe(true);
    await client.stop();
  });

  it('reports a failed socket send instead of silently losing a typed guest message', async () => {
    vi.stubGlobal('fetch', async () => typedSession());
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage(message => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    socketState.instances[0]!.canSend = false;
    client.sendText('help');
    expect(client.live).toBe(false);
    expect(messages).toEqual([expect.objectContaining({ from: 'system', text: expect.stringMatching(/not being sent/i) })]);
    await client.stop();
  });
});
