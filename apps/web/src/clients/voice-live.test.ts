import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientCommand, ServerEvent } from '@arbio-station/voice-contracts';
import type { SocketClientCallbacks } from '../../../voice/apps/web/src/lib/wsClient';
import type { MicrophoneCaptureCallbacks } from '../../../voice/apps/web/src/media/microphoneCapture';
import type { PlaybackControllerCallbacks } from '../../../voice/apps/web/src/media/playback';
import { initAuth } from '../auth/session';
import { type ChatMessage, connectLiveStation, createVoiceClient, type VoiceStatus } from './voice';

const socketState = vi.hoisted(() => ({
  mic: null as MicrophoneCaptureCallbacks | null,
  muted: [] as boolean[],
  micStartImpl: null as (() => Promise<void>) | null,
  stopAllCalls: [] as boolean[],
  cancelEpochCalls: [] as number[],
  playbackCallbacks: null as PlaybackControllerCallbacks | null,
  queuedItems: [] as string[],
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
    close() {
      this.state.closed = true;
    }
  },
}));

vi.mock('../../../voice/apps/web/src/media/microphoneCapture', () => ({
  MicrophoneCapture: class {
    constructor(callbacks: MicrophoneCaptureCallbacks) {
      socketState.mic = callbacks;
    }
    setMuted(muted: boolean) {
      socketState.muted.push(muted);
      socketState.mic?.onState(muted ? 'muted' : 'capturing');
    }
    start() {
      if (socketState.micStartImpl) return socketState.micStartImpl();
      socketState.mic?.onState('capturing');
      return Promise.resolve();
    }
    stop() {
      return Promise.resolve();
    }
  },
}));

vi.mock('../../../voice/apps/web/src/media/playback', () => ({
  PlaybackController: class {
    constructor(callbacks: PlaybackControllerCallbacks) {
      socketState.playbackCallbacks = callbacks;
    }
    setModeEpoch() {}
    unlock() {
      return Promise.resolve(true);
    }
    dispose() {
      socketState.queuedItems.length = 0;
      return Promise.resolve();
    }
    enqueue(event: { itemId?: string }) {
      if (event.itemId) socketState.queuedItems.push(event.itemId);
    }
    cancelEpoch(epoch: number) {
      socketState.cancelEpochCalls.push(epoch);
      for (const itemId of socketState.queuedItems.splice(0)) {
        socketState.playbackCallbacks?.onAcknowledgement(itemId, 'interrupted');
      }
    }
    stopAll(acknowledge = true) {
      socketState.stopAllCalls.push(acknowledge);
      const items = socketState.queuedItems.splice(0);
      if (acknowledge) {
        for (const itemId of items) {
          socketState.playbackCallbacks?.onAcknowledgement(itemId, 'interrupted');
        }
      }
    }
  },
}));

const options = { locale: 'it', unitId: 'unit-test', reservationId: 'stay-test' } as const;
const typedSession = (configured = false, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      session: {
        id: 'voice-test',
        modeEpoch: 0,
        mode: 'ai',
        transcript: [],
        providers: [{ id: 'gemini-voice', configured }],
      },
      tokens: { guest: 'test-session-capability' },
      links: { guest: '/guest' },
      ...extra,
    }),
    { status: 201 },
  );

beforeEach(() => {
  socketState.instances.length = 0;
  socketState.mic = null;
  socketState.muted.length = 0;
  socketState.micStartImpl = null;
  socketState.stopAllCalls.length = 0;
  socketState.cancelEpochCalls.length = 0;
  socketState.playbackCallbacks = null;
  socketState.queuedItems.length = 0;
  initAuth('verified-session-token');
  vi.stubGlobal('sessionStorage', { getItem: () => 'test-guest-token-for-central' });
  vi.stubGlobal('location', { origin: 'http://localhost:5173', protocol: 'http:', host: 'localhost:5173' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  initAuth(null);
});

describe('verified guest Station transport', () => {
  it('reports unavailable for a missing guest token unless a demo was explicitly requested', async () => {
    vi.useFakeTimers();
    initAuth(null);
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const notices = vi.fn();
    const client = createVoiceClient(notices);
    const messages: ChatMessage[] = [];
    client.onMessage((message) => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    expect(client.available).toBe(false);
    expect(client.live).toBe(false);
    expect(notices).toHaveBeenCalledExactlyOnceWith('centralUnavailable');
    expect(fetcher).not.toHaveBeenCalled();
    client.sendText('the heating is broken');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages).toHaveLength(2);
    expect(messages.every((message) => message.from === 'system')).toBe(true);
    await client.stop();
  });

  it('passes Italian through and sends typed turns to central without a Gemini key', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => typedSession());
    vi.stubGlobal('fetch', fetcher);
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage((message) => messages.push(message));
    await client.start(options);
    expect(client.live).toBe(true);
    expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toMatchObject({
      language: 'it',
      guestToken: 'verified-session-token',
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

  it.each(['network', 'central-503'] as const)('keeps queued guest text out of the mock on %s failure', async (failure) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { search: '?demo=1', origin: 'http://localhost:5173', protocol: 'http:', host: 'localhost:5173' });
    vi.stubGlobal('fetch', () =>
      failure === 'network' ? Promise.reject(new TypeError('connection refused')) : Promise.resolve(new Response('{}', { status: 503 })),
    );
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage((message) => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    expect(client.live).toBe(false);
    expect(client.available).toBe(false);
    expect(messages[0]).toMatchObject({ from: 'system', final: true });
    expect(messages[0]!.text).toMatch(/unavailable.*not being sent/i);
    client.sendText('Where is the heater?');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages).toHaveLength(2);
    expect(messages.every((message) => message.from === 'system')).toBe(true);
    expect(socketState.instances).toEqual([]);
    await client.stop();
  });

  it('reports a lost linked session honestly and never sends later turns to the mock', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => typedSession());
    const legacyNotice = vi.fn();
    const client = createVoiceClient(legacyNotice);
    const messages: ChatMessage[] = [];
    client.onMessage((message) => messages.push(message));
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
    expect(messages.every((message) => message.from === 'system')).toBe(true);
    await client.stop();
  });

  it('reports a failed socket send instead of silently losing a typed guest message', async () => {
    vi.stubGlobal('fetch', async () => typedSession());
    const client = createVoiceClient();
    const messages: ChatMessage[] = [];
    client.onMessage((message) => messages.push(message));
    await client.start({ ...options, locale: 'en' });
    socketState.instances[0]!.canSend = false;
    client.sendText('help');
    expect(client.live).toBe(false);
    expect(messages).toEqual([expect.objectContaining({ from: 'system', text: expect.stringMatching(/not being sent/i) })]);
    await client.stop();
  });

  it('BUG-30A: stops playback with acknowledge=false on server { type: "stopped" } and survives invalid_playback errors', async () => {
    vi.stubGlobal('fetch', async () => typedSession(true));
    const notices = vi.fn();
    const client = createVoiceClient(notices);
    await client.start(options);
    await client.startTalking();

    const socket = socketState.instances[0]!;
    socket.callbacks.onEvent({
      type: 'audio',
      pcm: 'AAAA',
      sampleRate: 24000,
      modeEpoch: 0,
      itemId: 'item-assistant-1',
      recipient: 'guest',
      source: 'arbio-station',
    });

    // Server sends barge-in stop: playback must stop with acknowledge = false (no playback command emitted)
    socket.callbacks.onEvent({ type: 'stopped', modeEpoch: 0 });
    expect(socketState.stopAllCalls).toEqual([false]);
    expect(socketState.cancelEpochCalls).toEqual([]);
    expect(socket.sent.filter((cmd) => cmd.type === 'playback')).toEqual([]);

    // Even if server sends a recoverable invalid_playback error, session MUST stay alive
    socket.callbacks.onEvent({
      type: 'error',
      code: 'invalid_playback',
      message: 'Playback claim does not match an item delivered to this participant.',
    });
    expect(client.live).toBe(true);
    expect(client.available).toBe(true);
    expect(socket.closed).toBe(false);
    expect(notices).not.toHaveBeenCalled();

    // Mic audio continues streaming after barge-in
    socketState.mic!.onFrame({ pcm: new Uint8Array([9, 8]), sampleRate: 16000, sequence: 1, capturedAtMs: 10 });
    expect(socket.sent).toContainEqual(expect.objectContaining({ type: 'audio', sequence: 1 }));
    await client.stop();
  });

  it('BUG-30B: drops transient mic PCM chunks during momentary WS reconnect without killing the session', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => typedSession(true));
    const notices = vi.fn();
    const client = createVoiceClient(notices);
    await client.start(options);
    await client.startTalking();

    const socket = socketState.instances[0]!;
    socketState.mic!.onFrame({ pcm: new Uint8Array([1, 2]), sampleRate: 16000, sequence: 1, capturedAtMs: 0 });
    expect(socket.sent).toHaveLength(1);

    // Simulate momentary socket disconnect (< 8s reconnect window)
    socket.canSend = false;
    socket.callbacks.onState('reconnecting', 1);
    socketState.mic!.onFrame({ pcm: new Uint8Array([3, 4]), sampleRate: 16000, sequence: 2, capturedAtMs: 80 });

    // Session MUST still be alive!
    expect(client.live).toBe(true);
    expect(client.available).toBe(true);
    expect(notices).not.toHaveBeenCalled();

    // Reconnect succeeds after 1.5s
    await vi.advanceTimersByTimeAsync(1500);
    socket.canSend = true;
    socket.callbacks.onEvent({ type: 'ready', role: 'guest', room: {} } as ServerEvent);
    socket.callbacks.onState('connected', 0);

    // Next PCM frame resumes with reset sequence = 1
    socketState.mic!.onFrame({ pcm: new Uint8Array([5, 6]), sampleRate: 16000, sequence: 3, capturedAtMs: 1600 });
    expect(socket.sent.at(-1)).toMatchObject({ type: 'audio', sampleRate: 16000, sequence: 1 });

    // Advance past 8s after reconnect: timer was cleared, so session stays alive
    await vi.advanceTimersByTimeAsync(10_000);
    expect(client.live).toBe(true);
    expect(notices).not.toHaveBeenCalled();

    // Now simulate a permanent disconnect exceeding 8s window
    socket.canSend = false;
    socket.callbacks.onState('disconnected', 1);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(client.live).toBe(false);
    expect(notices).toHaveBeenCalledExactlyOnceWith('centralUnavailable');
    await client.stop();
  });

  it('BUG-30C: connectLiveStation waits for getUserMedia before emitting listening and never flashes listening on mic denial', async () => {
    let resolveMic!: () => void;
    socketState.micStartImpl = () =>
      new Promise<void>((resolve) => {
        resolveMic = () => {
          socketState.mic?.onState('capturing');
          resolve();
        };
      });

    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => typedSession(true));
    vi.stubGlobal('fetch', fetcher);

    const statuses: VoiceStatus[] = [];
    const sessionPromise = connectLiveStation({
      token: 'explicit-guest-token',
      language: 'de',
      conversationId: 'cnv_shared123',
      reservationId: 'stay-test',
      onStatusChange: (s) => statuses.push(s),
    });

    // While getUserMedia is pending, status is strictly ['connecting'] — never 'listening'
    await vi.waitFor(() => expect(socketState.mic).not.toBeNull());
    expect(statuses).toEqual(['connecting']);

    // Verify token, language, and conversationId were forwarded to POST /api/sessions
    expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toMatchObject({
      language: 'de',
      guestToken: 'explicit-guest-token',
      conversationId: 'cnv_shared123',
    });

    // Resolve getUserMedia -> transitions to 'listening'
    resolveMic();
    const session = await sessionPromise;
    expect(statuses).toEqual(['connecting', 'listening']);
    expect(session.status).toBe('listening');
    await session.stop();

    // Now test denied microphone permission: must go connecting -> failed without ever emitting listening
    const deniedStatuses: VoiceStatus[] = [];
    const deniedNotices: string[] = [];
    socketState.micStartImpl = async () => {
      socketState.mic?.onState('denied');
      throw new DOMException('Permission denied', 'NotAllowedError');
    };

    const deniedSession = await connectLiveStation({
      token: 'explicit-guest-token',
      language: 'en',
      onStatusChange: (s) => deniedStatuses.push(s),
      onNotice: (n) => deniedNotices.push(n),
    });

    expect(deniedStatuses).toEqual(['connecting', 'failed']);
    expect(deniedStatuses).not.toContain('listening');
    expect(deniedNotices).toEqual(['micDenied']);
    expect(deniedSession.status).toBe('failed');
    await deniedSession.stop();
  });

  it('reports voice unavailable when a typed-only session has no configured audio provider', async () => {
    vi.stubGlobal('fetch', async () => typedSession(false));
    const notices = vi.fn();
    const client = createVoiceClient(notices);
    await client.start(options);
    const ok = await client.startTalking();
    expect(ok).toBe(false);
    expect(notices).toHaveBeenCalledWith('centralUnavailable');
    expect(client.available).toBe(false);
    expect(socketState.mic).toBeNull();
    await client.stop();
  });
});
