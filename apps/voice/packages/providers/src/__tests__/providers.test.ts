import { EventEmitter } from 'node:events';
import { Behavior, FunctionResponseScheduling, ThinkingLevel } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { SUPERVISOR_SYSTEM_PROMPT, VOICE_SYSTEM_PROMPT } from '@arbio-station/prompts';

import type {
  AudioInput,
  Guidance,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  SessionSnapshot,
  SourceReference,
  TranscriptItem,
} from '@arbio-station/voice-contracts';
import {
  AudioStreamTracker,
  BoundedQueue,
  CONTEXT_LOOKUP_TOOL_NAME,
  DEFAULT_GEMINI_VOICE_NAME,
  DEFAULT_GEMINI_VOICE_TEMPERATURE,
  GRADIUM_OUTPUT_PCM_FORMAT,
  GRADIUM_TARGET_VOICES,
  ProviderError,
  WS_CLOSED,
  WS_OPEN,
  base64ToPcm,
  connectTranscription,
  connectTranslation,
  connectVoice,
  createVonageRoom,
  createVonageToken,
  getProviderHealth,
  parsePcmSampleRateFromMimeType,
  pcmToBase64,
  resamplePcm16Mono,
  resolveGradiumEndpoints,
  sanitizeErrorMessage,
  supervise,
  type GeminiLiveSessionLike,
  type VoiceTimingMetric,
  type WebSocketLike,
} from '../index.js';

const DUMMY_GOOGLE_KEY = 'AIzaSyDummyTestKey0123456789abcdef';

it('central voice drops the independent Live reply and speaks only the announced answer once', async () => {
  const rec = createCallbackRecorder();
  let live!: Parameters<NonNullable<NonNullable<Parameters<typeof connectVoice>[4]>['connectLiveSession']>>[0]['callbacks'];
  const sent: unknown[] = [];
  const conn = await connectVoice(makeConfig({ centralAuthority: true, liveModel: 'gemini-3.8-live' }), 'en', 0, rec.callbacks, {
    connectLiveSession: async params => {
      live = params.callbacks;
      live.onopen?.();
      return { sendRealtimeInput() {}, sendClientContent: p => sent.push(p), close() {} };
    },
  });
  const reply = (text: string) => live.onmessage({ serverContent: {
    outputTranscription: { text, finished: true },
    modelTurn: { parts: [{ inlineData: { data: pcmToBase64(makePcm16(160)), mimeType: 'audio/pcm;rate=24000' } }] },
    turnComplete: true,
  } } as never);
  try {
    reply('Unconfirmed native answer.');
    expect(rec.audios).toHaveLength(0);
    expect(rec.transcripts).toHaveLength(0);
    conn.announce?.('The team has received your report.', 0);
    expect(sent).toHaveLength(1);
    reply('The team has received your report.');
    expect(rec.audios).toHaveLength(1);
    expect(rec.transcripts.filter(item => item.final && item.kind === 'assistant')).toHaveLength(1);
    reply('A late independent answer.');
    expect(rec.audios).toHaveLength(1);
  } finally { await conn.close(); }
});
const DUMMY_GRADIUM_KEY = 'gd_test_secret_key_998877665544';
const DUMMY_PEM_PRIVATE_KEY = [
  '-----BEGIN PRIVATE KEY-----',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7dummyKeyLine1',
  'dummyKeySecretLine29876543210abcdefGHIJKLMNOPQRSTUVWXYZ0123456789',
  '-----END PRIVATE KEY-----',
].join('\n');

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    googleApiKey: DUMMY_GOOGLE_KEY,
    liveModel: 'gemini-3.8-live-extended-thinking',
    supervisorModel: 'gemini-3.5-flash',
    translationModel: 'gradium-s2s',
    gradiumApiKey: DUMMY_GRADIUM_KEY,
    gradiumUrl: 'https://api.gradium.ai',
    vonageApplicationId: '00000000-1111-2222-3333-444444444444',
    vonagePrivateKey: DUMMY_PEM_PRIVATE_KEY,
    publicBaseUrl: 'http://127.0.0.1:3001',
    ...overrides,
  };
}

function makePcm16(sampleCount: number, seed = 100): Uint8Array {
  const bytes = new Uint8Array(sampleCount * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    const val = ((i * 37 + seed) % 16000) - 8000;
    view.setInt16(i * 2, val, true);
  }
  return bytes;
}

function makeAudioFrame(overrides: Partial<AudioInput> = {}): AudioInput {
  return {
    pcm: makePcm16(320, 42),
    sampleRate: 16000,
    sequence: 1,
    modeEpoch: 2,
    participantId: 'p-guest-1',
    role: 'guest',
    ...overrides,
  };
}

function createCallbackRecorder(): {
  callbacks: ProviderCallbacks;
  transcripts: Array<Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>>;
  audios: Array<{
    pcm: Uint8Array;
    sampleRate: number;
    modeEpoch: number;
    recipient: 'guest' | 'human';
    source: 'arbio-station' | 'translation';
    itemId?: string;
  }>;
  healths: ProviderHealth[];
  errors: Array<{ code: string; message: string }>;
  interruptedCount: () => number;
} {
  const transcripts: Array<
    Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>
  > = [];
  const audios: Array<{
    pcm: Uint8Array;
    sampleRate: number;
    modeEpoch: number;
    recipient: 'guest' | 'human';
    source: 'arbio-station' | 'translation';
    itemId?: string;
  }> = [];
  const healths: ProviderHealth[] = [];
  const errors: Array<{ code: string; message: string }> = [];
  let interrupted = 0;

  return {
    transcripts,
    audios,
    healths,
    errors,
    interruptedCount: () => interrupted,
    callbacks: {
      onTranscript: (item) => transcripts.push(item),
      onAudio: (audio) => audios.push(audio),
      onHealth: (health) => healths.push(health),
      onError: (error) => errors.push(error),
      onInterrupted: () => {
        interrupted += 1;
      },
    },
  };
}

class FakeWebSocket extends EventEmitter implements WebSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly sent: Array<Record<string, unknown>> = [];
  closedWithCode: number | null = null;
  terminated = false;

  constructor(url: string, headers: Record<string, string>) {
    super();
    this.url = url;
    this.headers = headers;
  }

  send(data: string): void {
    if (this.readyState !== WS_OPEN) {
      throw new Error('Socket is not open');
    }
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    this.closedWithCode = code;
    this.emit('close', code, Buffer.from(reason, 'utf8'));
  }

  terminate(): void {
    this.terminated = true;
    this.close(1006, 'terminated');
  }

  serverOpen(): void {
    this.readyState = WS_OPEN;
    this.emit('open');
  }

  serverSend(payload: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'));
  }

  serverRaw(raw: string): void {
    this.emit('message', raw);
  }

  serverError(err: Error): void {
    this.emit('error', err);
  }
}

function makeSessionSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: 'sess-01',
    unitId: 'unit-berlin-01',
    createdAt: '2026-11-28T10:00:00.000Z',
    status: 'active',
    mode: 'ai',
    modeEpoch: 2,
    version: 5,
    language: 'de',
    humanLanguage: 'en',
    transport: 'local',
    participants: [],
    transcript: [],
    cards: [],
    gaps: [],
    providers: [],
    demo: false,
    ...overrides,
  };
}

describe('Provider health, URL validation & credential sanitisation', () => {
  it('reports honest static unconfigured vs ready states and keeps translation unconditional on Gradium S2S', () => {
    const emptyConfig: ProviderConfig = {
      liveModel: 'gemini-3.8-live-extended-thinking',
      supervisorModel: 'gemini-3.5-flash',
      translationModel: '',
      publicBaseUrl: 'http://127.0.0.1:3001',
    };
    const unconfigured = getProviderHealth(emptyConfig);
    expect(unconfigured.every((h) => !h.configured)).toBe(true);
    expect(unconfigured.every((h) => h.state === 'unconfigured')).toBe(true);
    expect(unconfigured.some((h) => h.state === 'active')).toBe(false);

    // Full config reports Gradium S2S (never advertising a secondary LLM+TTS translator)
    const configured = getProviderHealth(makeConfig({ translationModel: '' }));
    expect(configured.every((h) => h.configured && h.state === 'ready')).toBe(true);
    expect(configured.some((h) => h.state === 'active')).toBe(false);
    const txHealth = configured.find((h) => h.id === 'translation');
    expect(txHealth?.detail).toContain('Gradium S2S (s2s-translate)');
    expect(txHealth?.detail).not.toContain('Contextual LLM');

    // Gradium-only (no Google key at all) keeps STT and S2S translation ready while Gemini stays unconfigured
    const gradiumOnly = getProviderHealth(
      makeConfig({ googleApiKey: undefined, liveModel: '', supervisorModel: '', translationModel: '' })
    );
    expect(gradiumOnly.find((h) => h.id === 'gemini-voice')?.state).toBe('unconfigured');
    expect(gradiumOnly.find((h) => h.id === 'gemini-supervisor')?.state).toBe('unconfigured');
    expect(gradiumOnly.find((h) => h.id === 'gradium-stt')?.state).toBe('ready');
    expect(gradiumOnly.find((h) => h.id === 'translation')?.state).toBe('ready');
    expect(gradiumOnly.find((h) => h.id === 'translation')?.detail).toContain('Gradium S2S');
  });

  it('rejects unsafe SSRF/non-TLS Gradium URLs (including trailing-dot and IPv4-mapped IPv6) and file-path Vonage keys', () => {
    expect(() => resolveGradiumEndpoints('http://api.gradium.ai')).toThrow(ProviderError);
    expect(() => resolveGradiumEndpoints('file:///etc/passwd')).toThrow(ProviderError);
    expect(() => resolveGradiumEndpoints('wss://127.0.0.1/api/speech/asr')).toThrow(ProviderError);
    expect(() => resolveGradiumEndpoints('wss://localhost./api/speech/s2s')).toThrow(ProviderError);
    expect(() => resolveGradiumEndpoints('wss://[::ffff:127.0.0.1]/api/speech/s2s')).toThrow(
      ProviderError
    );
    expect(() => resolveGradiumEndpoints('wss://100.64.0.1/api/speech/s2s')).toThrow(
      ProviderError
    );
    expect(() => resolveGradiumEndpoints('wss://169.254.169.254/latest')).toThrow(ProviderError);
    expect(() => resolveGradiumEndpoints('wss://user:secret@api.gradium.ai')).toThrow(
      ProviderError
    );
    expect(() =>
      resolveGradiumEndpoints('wss://api.gradium.ai/api/speech/asr?token=leak')
    ).toThrow(ProviderError);

    const resolved = resolveGradiumEndpoints('wss://eu.api.gradium.ai/api/speech/s2s');
    expect(resolved).toEqual({
      asrWsUrl: 'wss://eu.api.gradium.ai/api/speech/asr',
      ttsWsUrl: 'wss://eu.api.gradium.ai/api/speech/tts',
      s2sWsUrl: 'wss://eu.api.gradium.ai/api/speech/s2s',
      ttsHttpUrl: 'https://eu.api.gradium.ai/api/speech/tts',
    });

    const pathKeyHealth = getProviderHealth(
      makeConfig({ vonagePrivateKey: '/etc/passwd' })
    );
    const vonageEntry = pathKeyHealth.find((h) => h.id === 'vonage-room');
    expect(vonageEntry?.configured).toBe(false);
    expect(vonageEntry?.state).toBe('failed');
  });

  it('scrubs all configured keys, PEM blocks, headers and URL query tokens from errors', () => {
    const cfg = makeConfig();
    const rawError = new Error(
      `Failed req https://example.com?key=${DUMMY_GOOGLE_KEY}&token=${DUMMY_GRADIUM_KEY} x-api-key: ${DUMMY_GRADIUM_KEY} Bearer secret-jwt-999 ${DUMMY_PEM_PRIVATE_KEY}`
    );
    const sanitized = sanitizeErrorMessage(rawError, cfg);
    expect(sanitized).not.toContain(DUMMY_GOOGLE_KEY);
    expect(sanitized).not.toContain(DUMMY_GRADIUM_KEY);
    expect(sanitized).not.toContain('dummyKeySecretLine29876543210');
    expect(sanitized).not.toContain('secret-jwt-999');
    expect(sanitized).toContain('[REDACTED');
  });
});

describe('Audio format conversions, resampling, sequence/epoch tracker & bounded queue', () => {
  it('converts PCM16 <-> base64 losslessly and rejects misaligned/invalid payloads', () => {
    const pcm = makePcm16(160, 7);
    const encoded = pcmToBase64(pcm);
    const decoded = base64ToPcm(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(pcm));

    expect(() => pcmToBase64(new Uint8Array(0))).toThrow(ProviderError);
    expect(() => pcmToBase64(new Uint8Array(3))).toThrow(ProviderError);
    expect(() => base64ToPcm('not-valid-base64!!!')).toThrow(ProviderError);
    expect(() => base64ToPcm(Buffer.from([1, 2, 3]).toString('base64'))).toThrow(ProviderError);

    expect(parsePcmSampleRateFromMimeType('audio/pcm;rate=24000')).toBe(24000);
    expect(parsePcmSampleRateFromMimeType('audio/pcm; rate=16000')).toBe(16000);
    expect(parsePcmSampleRateFromMimeType(undefined, 24000)).toBe(24000);
  });

  it('resamples 16kHz mono PCM16 to 24kHz with 1.5x sample ratio', () => {
    const pcm16k = makePcm16(1280, 12); // 80ms @ 16kHz
    const pcm24k = resamplePcm16Mono(pcm16k, 16000, 24000);
    expect(pcm24k.byteLength).toBe(1920 * 2); // 80ms @ 24kHz = 3840 bytes

    const passthrough = resamplePcm16Mono(pcm24k, 24000, 24000);
    expect(passthrough).toBe(pcm24k);
  });

  it('validates modeEpoch, role, participantId, duplicate sequences and sequence gaps', () => {
    const tracker = new AudioStreamTracker({
      modeEpoch: 3,
      expectedRole: 'guest',
      expectedParticipantId: 'guest-a',
    });

    expect(tracker.accept(makeAudioFrame({ modeEpoch: 2, participantId: 'guest-a' }))).toEqual(
      expect.objectContaining({ ok: false, reason: 'stale_epoch' })
    );
    expect(
      tracker.accept(makeAudioFrame({ modeEpoch: 3, role: 'human', participantId: 'guest-a' }))
    ).toEqual(expect.objectContaining({ ok: false, reason: 'role_mismatch' }));
    expect(
      tracker.accept(makeAudioFrame({ modeEpoch: 3, role: 'guest', participantId: 'other' }))
    ).toEqual(expect.objectContaining({ ok: false, reason: 'participant_mismatch' }));

    const first = tracker.accept(
      makeAudioFrame({ modeEpoch: 3, participantId: 'guest-a', sequence: 10, sampleRate: 24000 })
    );
    expect(first).toEqual(expect.objectContaining({ ok: true, sequenceGap: 0 }));

    // Duplicate and out-of-order sequences rejected
    expect(
      tracker.accept(makeAudioFrame({ modeEpoch: 3, participantId: 'guest-a', sequence: 10 }))
    ).toEqual(expect.objectContaining({ ok: false, reason: 'duplicate_or_late_sequence' }));
    expect(
      tracker.accept(makeAudioFrame({ modeEpoch: 3, participantId: 'guest-a', sequence: 9 }))
    ).toEqual(expect.objectContaining({ ok: false, reason: 'duplicate_or_late_sequence' }));

    // Gap from 10 -> 14 reports 3 missing frames
    const gapped = tracker.accept(
      makeAudioFrame({ modeEpoch: 3, participantId: 'guest-a', sequence: 14 })
    );
    expect(gapped).toEqual(expect.objectContaining({ ok: true, sequenceGap: 3 }));
  });

  it('enforces maxItems, maxBytes, and maxAgeMs in BoundedQueue', () => {
    let clock = 1000;
    const drops: Array<{ reason: string; droppedCount: number }> = [];
    const queue = new BoundedQueue<Uint8Array>({
      maxItems: 3,
      maxBytes: 20,
      maxAgeMs: 500,
      now: () => clock,
      byteLengthOf: (b) => b.byteLength,
      onDrop: (d) => drops.push(d),
    });

    queue.push(new Uint8Array(8));
    queue.push(new Uint8Array(8));
    // Next push exceeds maxBytes=20, evicting oldest
    queue.push(new Uint8Array(8));
    expect(queue.size).toBe(2);
    expect(drops).toContainEqual({ reason: 'max_bytes', droppedCount: 1 });

    // Advance past maxAgeMs=500 -> stale items evicted
    clock += 600;
    expect(queue.shift()).toBeUndefined();
    expect(drops).toContainEqual({ reason: 'max_age', droppedCount: 2 });
  });
});

describe('Gemini Live native voice adapter (connectVoice)', () => {
  it('rejects unconfigured config without simulating live connection', async () => {
    const rec = createCallbackRecorder();
    await expect(
      connectVoice(makeConfig({ googleApiKey: '' }), 'en', 1, rec.callbacks)
    ).rejects.toThrow(ProviderError);
    expect(rec.healths.at(-1)?.state).toBe('unconfigured');
  });

  it('constructs default GoogleGenAI Live client with verified v1alpha endpoint, Puck voice, temperature 1.0, and ThinkingLevel.LOW for extended-thinking', async () => {
    const rec = createCallbackRecorder();
    let capturedClientOpts: unknown;
    let capturedModel = '';
    let capturedThinkingLevel: unknown;
    let capturedVoiceName: unknown;
    let capturedTemperature: unknown;
    let capturedTools: unknown;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live-extended-thinking' }),
      'en',
      1,
      rec.callbacks,
      {
        createGenAI: (opts) => {
          capturedClientOpts = opts;
          return {
            live: {
              connect: async (params) => {
                capturedModel = params.model;
                capturedThinkingLevel = params.config.thinkingConfig?.thinkingLevel;
                capturedVoiceName =
                  params.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName;
                capturedTemperature = params.config.temperature;
                capturedTools = params.config.tools;
                params.callbacks.onopen?.();
                return {
                  sendRealtimeInput: () => undefined,
                  sendClientContent: () => undefined,
                  close: () => undefined,
                };
              },
            },
          };
        },
      }
    );

    expect(capturedClientOpts).toEqual({
      apiKey: DUMMY_GOOGLE_KEY,
      vertexai: false,
      httpOptions: { apiVersion: 'v1alpha' },
    });
    expect(capturedModel).toBe('gemini-3.8-live-extended-thinking');
    expect(capturedThinkingLevel).toBe(ThinkingLevel.LOW);
    expect(capturedVoiceName).toBe(DEFAULT_GEMINI_VOICE_NAME);
    expect(capturedTemperature).toBe(DEFAULT_GEMINI_VOICE_TEMPERATURE);
    // No phantom context tool advertised when no lookup handler is wired
    expect(capturedTools).toBeUndefined();
    await conn.close();
  });

  it('prevents unsolicited background turn completion, deduplicates repeated guidance, suppresses stale post-answer clarifications, and handles NON_BLOCKING tool lifecycle + timing metrics', async () => {
    const rec = createCallbackRecorder();
    const clientSent: Array<{ turnComplete?: boolean; turns?: unknown }> = [];
    const toolResponsesSent: unknown[] = [];
    const metrics: VoiceTimingMetric[] = [];
    let clock = 1_000;
    let capturedCallbacks: Parameters<
      NonNullable<NonNullable<Parameters<typeof connectVoice>[4]>['connectLiveSession']>
    >[0]['callbacks'] | null = null;
    let capturedTools: unknown;

    let resolveFirstLookup!: (val: {
      facts: Array<{ id: string; title: string; page?: number; excerpt: string }>;
    }) => void;
    let resolveCancelledLookup!: (val: {
      facts: Array<{ id: string; title: string; page?: number; excerpt: string }>;
    }) => void;

    const conn = await connectVoice(
      makeConfig({ liveModel: 'gemini-3.8-live' }),
      'en',
      2,
      rec.callbacks,
      {
        now: () => clock,
        onTimingMetric: (m) => metrics.push(m),
        lookupContext: (query) =>
          new Promise((resolve) => {
            if (query.includes('cancelled')) {
              resolveCancelledLookup = resolve;
            } else {
              resolveFirstLookup = resolve;
            }
          }),
        connectLiveSession: async (params) => {
          // Non-extended-thinking model omits thinkingConfig and registers NON_BLOCKING lookup tool
          expect(params.config.thinkingConfig).toBeUndefined();
          capturedTools = params.config.tools;
          capturedCallbacks = params.callbacks;
          clock += 45;
          params.callbacks.onopen?.();
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: (p) => clientSent.push(p as never),
            sendToolResponse: (p) => toolResponsesSent.push(p),
            close: () => undefined,
          };
        },
      }
    );

    expect(JSON.stringify(capturedTools)).toContain(CONTEXT_LOOKUP_TOOL_NAME);
    expect(JSON.stringify(capturedTools)).toContain(Behavior.NON_BLOCKING);
    expect(metrics).toContainEqual({
      kind: 'connection_setup',
      durationMs: 45,
      model: 'gemini-3.8-live',
    });

    const baseGuidance: Guidance = {
      id: 'g-1',
      sessionId: 'sess-1',
      basedOnVersion: 2,
      modeEpoch: 2,
      action: 'answer',
      text: 'Extra blankets are in the bedroom wardrobe.',
      sourceIds: ['guide-p4'],
      uncertainties: [],
      createdAt: '2026-11-28T10:00:00Z',
      status: 'applied',
    };

    // Background guide() while idle MUST use turnComplete: false (never forcing an unsolicited reply)
    conn.guide(baseGuidance);
    expect(clientSent).toHaveLength(1);
    expect(clientSent[0]?.turnComplete).toBe(false);

    // Exact ID repeat AND semantic duplicate with a new ID are both suppressed
    conn.guide(baseGuidance);
    conn.guide({
      ...baseGuidance,
      id: 'g-2',
      text: '  extra blankets   are in the bedroom wardrobe. ',
    });
    expect(clientSent).toHaveLength(1);

    // Spoken turn latency: inputTranscription(finished=true) -> first model audio chunk
    const samplePcm = makePcm16(160, 11);
    capturedCallbacks!.onmessage({
      serverContent: {
        inputTranscription: { text: 'Where are the blankets?', finished: true },
      },
    } as never);
    clock += 310;
    capturedCallbacks!.onmessage({
      serverContent: {
        modelTurn: {
          parts: [
            { inlineData: { data: pcmToBase64(samplePcm), mimeType: 'audio/pcm;rate=24000' } },
          ],
        },
        outputTranscription: { text: 'They are in the bedroom wardrobe.', finished: true },
        turnComplete: true,
      },
    } as never);
    expect(metrics).toContainEqual({
      kind: 'speech_end_to_first_audio',
      durationMs: 310,
      model: 'gemini-3.8-live',
    });

    // Late ungrounded clarification arriving AFTER Arbio Station already answered this turn is suppressed
    conn.guide({
      ...baseGuidance,
      id: 'g-late-clarify',
      action: 'clarify',
      text: 'Ask which room needs blankets.',
      sourceIds: [],
    });
    expect(clientSent).toHaveLength(1);

    // Distinct text-prompt latency measurement (not conflated with speech_end_to_first_audio)
    conn.sendText('And what about Wi-Fi?');
    expect(clientSent).toHaveLength(2);
    expect(clientSent[1]?.turnComplete).toBe(true);
    clock += 190;
    capturedCallbacks!.onmessage({
      serverContent: {
        modelTurn: {
          parts: [
            { inlineData: { data: pcmToBase64(samplePcm), mimeType: 'audio/pcm;rate=24000' } },
          ],
        },
        turnComplete: true,
      },
    } as never);
    expect(metrics).toContainEqual({
      kind: 'text_prompt_to_first_audio',
      durationMs: 190,
      model: 'gemini-3.8-live',
    });

    // Tool call lifecycle: valid correlated call vs server-cancelled call
    capturedCallbacks!.onmessage({
      toolCall: {
        functionCalls: [
          { id: 'call-valid-1', name: CONTEXT_LOOKUP_TOOL_NAME, args: { query: 'wifi' } },
          {
            id: 'call-cancelled-2',
            name: CONTEXT_LOOKUP_TOOL_NAME,
            args: { query: 'cancelled query' },
          },
        ],
      },
    } as never);
    capturedCallbacks!.onmessage({
      toolCallCancellation: { ids: ['call-cancelled-2'] },
    } as never);

    resolveCancelledLookup({
      facts: [{ id: 'stale-src', title: 'Stale', excerpt: 'Should be dropped' }],
    });
    resolveFirstLookup({
      facts: [{ id: 'wifi-p1', title: 'House Guide', page: 1, excerpt: 'Network ArbioGuest' }],
    });

    await vi.waitFor(() => {
      expect(toolResponsesSent).toHaveLength(1);
    });
    expect(JSON.stringify(toolResponsesSent[0])).toContain('call-valid-1');
    expect(JSON.stringify(toolResponsesSent[0])).toContain(FunctionResponseScheduling.WHEN_IDLE);
    expect(JSON.stringify(toolResponsesSent)).not.toContain('call-cancelled-2');

    await conn.close();
  });

  it('streams audio/guidance, strips hidden thoughts, clears recipient playback on barge-in without muting follow-up turn, and closes idempotently', async () => {
    const rec = createCallbackRecorder();
    const realtimeSent: unknown[] = [];
    const clientSent: unknown[] = [];
    let closedCount = 0;
    let capturedCallbacks: Parameters<
      NonNullable<NonNullable<Parameters<typeof connectVoice>[4]>['connectLiveSession']>
    >[0]['callbacks'] | null = null;

    const fakeSession: GeminiLiveSessionLike = {
      sendRealtimeInput: (p) => realtimeSent.push(p),
      sendClientContent: (p) => clientSent.push(p),
      close: () => {
        closedCount += 1;
      },
    };

    const conn = await connectVoice(makeConfig(), 'de', 4, rec.callbacks, {
      connectLiveSession: async (params) => {
        expect(params.apiKey).toBe(DUMMY_GOOGLE_KEY);
        expect(params.config.outputAudioTranscription).toEqual({});
        expect(JSON.stringify(params.config.systemInstruction)).toContain(
          VOICE_SYSTEM_PROMPT.slice(0, 40)
        );
        capturedCallbacks = params.callbacks;
        params.callbacks.onopen?.();
        return fakeSession;
      },
    });

    expect(rec.healths.at(-1)?.state).toBe('active');

    // Stale epoch and human-role frames are ignored
    conn.sendAudio(makeAudioFrame({ modeEpoch: 3, sequence: 1 }));
    conn.sendAudio(makeAudioFrame({ modeEpoch: 4, role: 'human', sequence: 2 }));
    expect(realtimeSent).toHaveLength(0);

    // Valid guest frame is forwarded
    conn.sendAudio(makeAudioFrame({ modeEpoch: 4, role: 'guest', sequence: 3, sampleRate: 16000 }));
    expect(realtimeSent).toHaveLength(1);

    // Stale guidance ignored; valid guidance applied and sourceIds stamped on assistant output
    const staleGuidance: Guidance = {
      id: 'g-stale',
      sessionId: 'sess-1',
      basedOnVersion: 1,
      modeEpoch: 3,
      action: 'answer',
      text: 'Old epoch guidance',
      sourceIds: ['src-old'],
      uncertainties: [],
      createdAt: '2026-11-28T10:00:00Z',
      status: 'pending',
    };
    const validGuidance: Guidance = {
      ...staleGuidance,
      id: 'g-valid',
      modeEpoch: 4,
      text: 'Wi-Fi network is ArbioGuest on page 2.',
      sourceIds: ['house-p2'],
    };
    conn.guide(staleGuidance);
    expect(clientSent).toHaveLength(0);
    conn.guide(validGuidance);
    expect(clientSent).toHaveLength(1);

    // Server sends hidden thought + PCM audio + outputTranscription
    const samplePcm = makePcm16(240, 99);
    capturedCallbacks!.onmessage({
      serverContent: {
        modelTurn: {
          parts: [
            { text: 'SECRET_INTERNAL_CHAIN_OF_THOUGHT', thought: true },
            {
              inlineData: {
                data: pcmToBase64(samplePcm),
                mimeType: 'audio/pcm;rate=24000',
              },
            },
          ],
        },
        outputTranscription: {
          text: 'Das WLAN heißt ArbioGuest.',
          languageCode: 'de-DE',
          finished: false,
        },
      },
    } as never);

    expect(rec.audios).toHaveLength(1);
    expect(rec.audios[0]).toMatchObject({
      sampleRate: 24000,
      modeEpoch: 4,
      recipient: 'guest',
      source: 'arbio-station',
    });
    expect(rec.transcripts.some((t) => t.text.includes('SECRET_INTERNAL_CHAIN_OF_THOUGHT'))).toBe(
      false
    );
    expect(rec.transcripts.at(-1)).toMatchObject({
      role: 'arbio-station',
      kind: 'assistant',
      language: 'de',
      text: 'Das WLAN heißt ArbioGuest.',
      sourceIds: ['house-p2'],
      delivery: 'partial',
      recipient: 'guest',
      modeEpoch: 4,
      final: false,
    });

    // Client interrupt mid-turn suppresses trailing audio chunks of this turn and marks transcript interrupted
    conn.interrupt();
    conn.interrupt(); // idempotent
    expect(rec.transcripts.at(-1)).toMatchObject({
      delivery: 'interrupted',
      final: true,
    });

    capturedCallbacks!.onmessage({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                data: pcmToBase64(samplePcm),
                mimeType: 'audio/pcm;rate=24000',
              },
            },
          ],
        },
      },
    } as never);
    expect(rec.audios).toHaveLength(1);

    // Server-detected barge-in (even when Gemini omits turnComplete on the aborted turn!)
    // promptly fires onInterrupted to clear recipient playback and lifts suppression for the new turn
    capturedCallbacks!.onmessage({
      serverContent: { interrupted: true },
    } as never);
    expect(rec.interruptedCount()).toBe(1);

    // Follow-up model turn after guest barge-in plays immediately without requiring sendText
    capturedCallbacks!.onmessage({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                data: pcmToBase64(samplePcm),
                mimeType: 'audio/pcm;rate=24000',
              },
            },
          ],
        },
        outputTranscription: {
          text: 'Gerne, ich prüfe die Küche.',
          finished: true,
        },
        turnComplete: true,
      },
    } as never);
    expect(rec.audios).toHaveLength(2);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Gerne, ich prüfe die Küche.',
      delivery: 'generated',
      final: true,
    });

    await conn.close();
    await conn.close(); // idempotent
    expect(closedCount).toBe(1);
    expect(rec.healths.at(-1)?.state).toBe('ready');
  });

  it('restoreContext preserves public originals, corrections and delivery truth while excluding private notices, guidance, and undelivered text', async () => {
    const rec = createCallbackRecorder();
    const clientSent: Array<{
      turns?: Array<{ role?: string; parts?: Array<{ text?: string }> }>;
      turnComplete?: boolean;
    }> = [];

    const conn = await connectVoice(makeConfig(), 'en', 2, rec.callbacks, {
      connectLiveSession: async (params) => {
        params.callbacks.onopen?.();
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: (p) => clientSent.push(p as never),
          close: () => undefined,
        };
      },
    });

    const baseItem = {
      sessionId: 'sess-1',
      language: 'en' as const,
      timestamp: '2026-11-28T10:01:00Z',
      sourceIds: [] as string[],
      revision: 1,
      provider: 'test',
      modeEpoch: 1,
      final: true,
    };

    conn.restoreContext?.([
      // Superseded statement — must be excluded because t-2 supersedes it
      {
        ...baseItem,
        id: 't-1',
        participantId: 'human-1',
        role: 'human',
        kind: 'original',
        text: 'Technician arrives at 15:00.',
        delivery: 'received',
      },
      // Human correction superseding t-1 — must be included and marked corrected
      {
        ...baseItem,
        id: 't-2',
        participantId: 'human-1',
        role: 'human',
        kind: 'original',
        text: 'Correction: technician arrives at 17:00, not 15:00.',
        revision: 2,
        supersedes: 't-1',
        delivery: 'received',
      },
      // Private operator notice — must NEVER be restored
      {
        ...baseItem,
        id: 't-notice',
        participantId: 'system',
        role: 'system',
        kind: 'notice',
        text: 'PRIVATE_OPERATOR_NOTICE_SENTINEL',
        delivery: 'generated',
        recipient: 'operator',
      },
      // Translation item — excluded in favour of observable originals
      {
        ...baseItem,
        id: 't-trans',
        participantId: 'human-1',
        role: 'human',
        kind: 'translation',
        text: 'TRANSLATION_DUPLICATE_SENTINEL',
        delivery: 'rendered',
        recipient: 'guest',
      },
      // Interrupted assistant item — must NOT be restored as heard
      {
        ...baseItem,
        id: 't-arbio-station-interrupted',
        participantId: 'arbio-station',
        role: 'arbio-station',
        kind: 'assistant',
        text: 'UNDELIVERED_INTERRUPTED_SENTINEL',
        delivery: 'interrupted',
        recipient: 'guest',
      },
      // Never-queued ('generated') assistant item — must NOT be restored as heard
      {
        ...baseItem,
        id: 't-arbio-station-generated-only',
        participantId: 'arbio-station',
        role: 'arbio-station',
        kind: 'assistant',
        text: 'NEVER_QUEUED_SENTINEL',
        delivery: 'generated',
        recipient: 'guest',
      },
      // Uncertain ('partial') assistant item — preserved with explicit uncertain-delivery note, NOT as plain heard model output
      {
        ...baseItem,
        id: 't-arbio-station-partial',
        participantId: 'arbio-station',
        role: 'arbio-station',
        kind: 'assistant',
        text: 'Spare blankets are in the bedroom wardrobe.',
        delivery: 'partial',
        recipient: 'guest',
      },
      // Confirmed rendered assistant item — restored as model turn
      {
        ...baseItem,
        id: 't-arbio-station-rendered',
        participantId: 'arbio-station',
        role: 'arbio-station',
        kind: 'assistant',
        text: 'I noted that only the bedroom radiator is cold.',
        delivery: 'rendered',
        recipient: 'guest',
      },
      // Accidental private directive sentinel — must NEVER be restored
      {
        ...baseItem,
        id: 't-leak',
        participantId: 'guest-1',
        role: 'guest',
        kind: 'original',
        text: '[PRIVATE SUPERVISOR GUIDANCE — SECRET_LOCKBOX_0000]',
        delivery: 'received',
      },
    ]);

    expect(clientSent).toHaveLength(1);
    const payload = clientSent[0]!;
    expect(payload.turnComplete).toBe(false);
    const serialized = JSON.stringify(payload.turns);

    expect(serialized).not.toContain('Technician arrives at 15:00.');
    expect(serialized).toContain('[human, corrected] Correction: technician arrives at 17:00');
    expect(serialized).not.toContain('PRIVATE_OPERATOR_NOTICE_SENTINEL');
    expect(serialized).not.toContain('TRANSLATION_DUPLICATE_SENTINEL');
    expect(serialized).not.toContain('UNDELIVERED_INTERRUPTED_SENTINEL');
    expect(serialized).not.toContain('NEVER_QUEUED_SENTINEL');
    expect(serialized).not.toContain('SECRET_LOCKBOX_0000');

    // Partial assistant output is annotated as unconfirmed delivery (role: 'user'), while rendered output is role: 'model'
    const partialTurn = payload.turns?.find((t) =>
      t.parts?.[0]?.text?.includes('Spare blankets are in the bedroom wardrobe.')
    );
    expect(partialTurn?.role).toBe('user');
    expect(partialTurn?.parts?.[0]?.text).toContain('delivery=partial');
    expect(partialTurn?.parts?.[0]?.text).toContain('not confirmed heard');

    const renderedTurn = payload.turns?.find((t) =>
      t.parts?.[0]?.text?.includes('only the bedroom radiator is cold')
    );
    expect(renderedTurn?.role).toBe('model');

    await conn.close();
  });
});

describe('Gradium Original STT adapter (connectTranscription)', () => {
  it('follows Gradium ASR protocol, advances modeEpoch across transitions, isolates speakers, and drains cleanly', async () => {
    const rec = createCallbackRecorder();
    let socket!: FakeWebSocket;

    const stt = await connectTranscription(
      makeConfig(),
      {
        language: 'fr',
        role: 'guest',
        participantId: 'guest-fr-1',
        modeEpoch: 5,
      },
      rec.callbacks,
      {
        createWebSocket: (url, headers) => {
          socket = new FakeWebSocket(url, headers);
          queueMicrotask(() => socket.serverOpen());
          return socket;
        },
      }
    );

    expect(socket.url).toBe('wss://api.gradium.ai/api/speech/asr');
    expect(socket.headers['x-api-key']).toBe(DUMMY_GRADIUM_KEY);
    expect(socket.sent[0]).toEqual({
      type: 'setup',
      model_name: 'default',
      input_format: 'pcm',
      json_config: {
        language: 'fr',
        delay_in_frames: 10,
      },
    });

    // Audio sent before `ready` is queued safely, not sent prematurely
    stt.sendAudio(
      makeAudioFrame({
        modeEpoch: 5,
        role: 'guest',
        participantId: 'guest-fr-1',
        sequence: 1,
        sampleRate: 16000,
      })
    );
    // Wrong participant / wrong role are rejected
    stt.sendAudio(
      makeAudioFrame({
        modeEpoch: 5,
        role: 'human',
        participantId: 'human-de-1',
        sequence: 2,
      })
    );
    expect(socket.sent).toHaveLength(1);

    // Server sends `ready` -> queued resampled 24kHz audio flushes immediately
    socket.serverSend({ type: 'ready', sample_rate: 24000, frame_size: 1920 });
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]?.type).toBe('audio');

    // Interim `text` followed by `end_text`
    socket.serverSend({ type: 'text', text: 'Bonjour,', start_s: 0.4 });
    socket.serverSend({ type: 'text', text: "l'eau est froide", start_s: 0.8 });
    expect(rec.transcripts.at(-1)).toMatchObject({
      participantId: 'guest-fr-1',
      role: 'guest',
      kind: 'original',
      language: 'fr',
      text: "Bonjour, l'eau est froide",
      startMs: 400,
      delivery: 'received',
      provider: 'gradium-stt',
      modeEpoch: 5,
      final: false,
    });

    socket.serverSend({ type: 'end_text', stop_s: 1.95 });
    expect(rec.transcripts.every((item) => !item.final)).toBe(true);
    socket.serverSend({ type: 'flushed' });
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: "Bonjour, l'eau est froide",
      startMs: 400,
      endMs: 1950,
      final: true,
    });

    // Mode transition advances epoch 5 -> 6 cleanly while rejecting subsequent stale epoch 5 frames
    stt.sendAudio(
      makeAudioFrame({
        modeEpoch: 6,
        role: 'guest',
        participantId: 'guest-fr-1',
        sequence: 0,
      })
    );
    const countAfterEpoch6 = socket.sent.length;
    stt.sendAudio(
      makeAudioFrame({
        modeEpoch: 5,
        role: 'guest',
        participantId: 'guest-fr-1',
        sequence: 99,
      })
    );
    expect(socket.sent.length).toBe(countAfterEpoch6);
    socket.serverSend({ type: 'text', text: 'Toujours froide.', start_s: 2.1 });
    socket.serverSend({ type: 'end_text', stop_s: 3.0 });
    expect(rec.transcripts.at(-1)).toMatchObject({
      modeEpoch: 6,
      final: true,
    });

    const closing = stt.close();
    expect(socket.sent.some((m) => m.type === 'end_of_stream')).toBe(true);
    socket.serverSend({ type: 'end_of_stream' });
    await closing;
    await stt.close(); // idempotent
  });

  it('stamps provider-detected language under auto-detect when reported, falls back safely to contract Language otherwise, scrubs keys, and cleans up failed connect sockets', async () => {
    const rec = createCallbackRecorder();
    let socket!: FakeWebSocket;

    const stt = await connectTranscription(
      makeConfig(),
      {
        language: 'en',
        role: 'human',
        participantId: 'human-1',
        modeEpoch: 1,
      },
      rec.callbacks,
      {
        autoDetectLanguage: true,
        createWebSocket: (url, headers) => {
          socket = new FakeWebSocket(url, headers);
          queueMicrotask(() => socket.serverOpen());
          return socket;
        },
      }
    );

    expect(socket.sent[0]).toMatchObject({
      type: 'setup',
      json_config: { language: 'any' },
    });

    // Segment 1: Gradium reports detected German (`de-DE`) despite `en` fallback
    socket.serverSend({ type: 'ready' });
    socket.serverSend({
      type: 'text',
      text: 'Ich prüfe den Heizkörper.',
      language_code: 'de-DE',
      start_s: 0.2,
    });
    socket.serverSend({ type: 'end_text', stop_s: 1.4 });
    expect(rec.transcripts.at(-1)?.language).toBe('de');

    // Segment 2: Gradium reports French (`fr`) on `text`
    socket.serverSend({
      type: 'text',
      text: 'Un instant.',
      detected_language: 'fr',
      start_s: 1.6,
    });
    socket.serverSend({ type: 'end_text', stop_s: 2.1 });
    expect(rec.transcripts.at(-1)?.language).toBe('fr');

    // Server error scrubs secret key
    socket.serverSend({
      type: 'error',
      code: 1008,
      message: `Auth rejected for x-api-key: ${DUMMY_GRADIUM_KEY}`,
    });
    expect(rec.errors.at(-1)?.message).not.toContain(DUMMY_GRADIUM_KEY);
    expect(rec.errors.at(-1)?.message).toContain('[REDACTED]');
    await stt.close();

    // Connect timeout terminates stalled socket and emits zero spurious post-timeout disconnect errors
    const timeoutRec = createCallbackRecorder();
    let stalledSocket!: FakeWebSocket;
    await expect(
      connectTranscription(
        makeConfig(),
        { language: 'en', role: 'guest', participantId: 'guest-t', modeEpoch: 1 },
        timeoutRec.callbacks,
        {
          connectTimeoutMs: 15,
          createWebSocket: (url, headers) => {
            stalledSocket = new FakeWebSocket(url, headers);
            return stalledSocket;
          },
        }
      )
    ).rejects.toMatchObject({ code: 'STT_CONNECT_TIMEOUT' });

    expect(stalledSocket.terminated).toBe(true);
    expect(timeoutRec.errors).toEqual([]);
  });

  it('coalesces single-word Gradium end_text bursts into one live sentence and commits cleanly after silence', async () => {
    const rec = createCallbackRecorder();
    let socket!: FakeWebSocket;

    const stt = await connectTranscription(
      makeConfig(),
      { language: 'en', role: 'guest', participantId: 'guest-words', modeEpoch: 1 },
      rec.callbacks,
      {
        utteranceSilenceMs: 60,
        createWebSocket: (url, headers) => {
          socket = new FakeWebSocket(url, headers);
          queueMicrotask(() => socket.serverOpen());
          return socket;
        },
      }
    );

    socket.serverSend({ type: 'ready' });
    socket.serverSend({ type: 'text', text: 'hey', start_s: 0.1 });
    socket.serverSend({ type: 'end_text', stop_s: 0.25 });
    socket.serverSend({ type: 'text', text: 'my', start_s: 0.3 });
    socket.serverSend({ type: 'end_text', stop_s: 0.45 });
    socket.serverSend({ type: 'text', text: 'heater', start_s: 0.5 });
    socket.serverSend({ type: 'end_text', stop_s: 0.8 });

    // While words are still streaming back-to-back, they grow a single interim utterance (not 3 final rows)
    expect(rec.transcripts.every((t) => t.final === false)).toBe(true);
    expect(rec.transcripts.at(-1)?.text).toBe('hey my heater');

    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'hey my heater',
      startMs: 100,
      endMs: 800,
      final: true,
    });

    await stt.close();
  });
});

describe('Gradium Native S2S Speech Translation adapter (connectTranslation)', () => {
  it('supports Italian target language out of the box and accepts a configured Italian voice override', async () => {
    const options = {
      sourceLanguage: 'en', targetLanguage: 'it', sourceRole: 'human', participantId: 'human-en', modeEpoch: 8,
    } as const;
    const createWebSocket = vi.fn((url: string, headers: Record<string, string>) => {
      const ws = new FakeWebSocket(url, headers);
      queueMicrotask(() => ws.serverOpen());
      return ws;
    });
    const defaultTx = await connectTranslation(makeConfig(), options, createCallbackRecorder().callbacks, {
      createWebSocket,
    });
    expect(createWebSocket.mock.results[0]!.value.sent[0]).toMatchObject({
      voice_id: GRADIUM_TARGET_VOICES.it,
      json_config: { target_language: 'it' },
    });
    await defaultTx.close();

    const tx = await connectTranslation(
      { ...makeConfig(), gradiumVoices: { it: 'configured_italian_voice' } },
      options, createCallbackRecorder().callbacks, { createWebSocket },
    );
    expect(createWebSocket.mock.results[1]!.value.sent[0]).toMatchObject({
      voice_id: 'configured_italian_voice', json_config: { target_language: 'it' },
    });
    await tx.close();
  });

  it('operates two independent concurrent S2S streams without Google keys, using canonical setup, PCM format pairing, catalog voices, and optional voice overrides', async () => {
    const guestToHumanRec = createCallbackRecorder();
    const humanToGuestRec = createCallbackRecorder();
    const openedSockets: FakeWebSocket[] = [];

    // Explicitly strip all Google keys/models to prove complete independence from Gemini
    const gradiumOnlyConfig = makeConfig({
      googleApiKey: undefined,
      liveModel: '',
      supervisorModel: '',
      translationModel: '',
    });

    const [guestToHuman, humanToGuest] = await Promise.all([
      connectTranslation(
        gradiumOnlyConfig,
        {
          sourceLanguage: 'fr',
          targetLanguage: 'de',
          sourceRole: 'guest',
          participantId: 'guest-fr',
          modeEpoch: 7,
        },
        guestToHumanRec.callbacks,
        {
          createWebSocket: (url, headers) => {
            const ws = new FakeWebSocket(url, headers);
            openedSockets.push(ws);
            queueMicrotask(() => ws.serverOpen());
            return ws;
          },
        }
      ),
      connectTranslation(
        gradiumOnlyConfig,
        {
          sourceLanguage: 'de',
          targetLanguage: 'en',
          sourceRole: 'human',
          participantId: 'human-de',
          modeEpoch: 7,
        },
        humanToGuestRec.callbacks,
        {
          createWebSocket: (url, headers) => {
            const ws = new FakeWebSocket(url, headers);
            openedSockets.push(ws);
            queueMicrotask(() => ws.serverOpen());
            return ws;
          },
        }
      ),
    ]);

    // Exactly one native /s2s socket per direction (never /asr or /tts)
    expect(openedSockets).toHaveLength(2);
    const [g2hWs, h2gWs] = openedSockets as [FakeWebSocket, FakeWebSocket];
    expect(g2hWs.url).toBe('wss://api.gradium.ai/api/speech/s2s');
    expect(h2gWs.url).toBe('wss://api.gradium.ai/api/speech/s2s');

    // Canonical setup fields, verified PCM format pairing, and authenticated catalog voices
    expect(g2hWs.sent[0]).toEqual({
      type: 'setup',
      model_name: 's2s-translate',
      stt_model_name: 'stt-translate',
      tts_model_name: 'default',
      input_format: 'pcm',
      output_format: GRADIUM_OUTPUT_PCM_FORMAT,
      voice_id: GRADIUM_TARGET_VOICES.de, // Carlotta KTGOT2zKx4qk7BbF
      json_config: { target_language: 'de' },
    });
    expect(h2gWs.sent[0]).toEqual({
      type: 'setup',
      model_name: 's2s-translate',
      stt_model_name: 'stt-translate',
      tts_model_name: 'default',
      input_format: 'pcm',
      output_format: 'pcm_24000',
      voice_id: GRADIUM_TARGET_VOICES.en, // Everly vjFyp2BcCyTlUmYb
      json_config: { target_language: 'en' },
    });
    expect(GRADIUM_TARGET_VOICES).toEqual({
      en: 'vjFyp2BcCyTlUmYb',
      de: 'KTGOT2zKx4qk7BbF',
      fr: 'm8gFF1h4OyN25fRO',
      it: 'm8gFF1h4OyN25fRO',
    });

    // Direction independence: g2hWs has NOT even sent `ready` yet (stalled), while h2gWs streams freely!
    h2gWs.serverSend({ type: 'ready', sample_rate: 24000 });

    guestToHuman.sendAudio(
      makeAudioFrame({ modeEpoch: 7, role: 'guest', participantId: 'guest-fr', sequence: 1 })
    );
    humanToGuest.sendAudio(
      makeAudioFrame({ modeEpoch: 7, role: 'human', participantId: 'human-de', sequence: 1 })
    );

    // Wrong role / stale epoch rejected without contaminating stream
    humanToGuest.sendAudio(
      makeAudioFrame({ modeEpoch: 7, role: 'guest', participantId: 'guest-fr', sequence: 2 })
    );
    humanToGuest.sendAudio(
      makeAudioFrame({ modeEpoch: 6, role: 'human', participantId: 'human-de', sequence: 2 })
    );

    expect(g2hWs.sent).toHaveLength(1); // still queued waiting for g2h `ready`
    expect(h2gWs.sent.filter((m) => m.type === 'audio')).toHaveLength(1);

    const outChunk = makePcm16(480, 21);
    h2gWs.serverSend({ type: 'text', text: 'Could you check', start_s: 0.25 });
    expect(humanToGuestRec.transcripts.at(-1)).toMatchObject({
      role: 'human',
      kind: 'translation',
      language: 'en',
      recipient: 'guest',
      provider: 'gradium-s2s',
      delivery: 'partial',
      final: false,
    });

    h2gWs.serverSend({ type: 'audio', audio: pcmToBase64(outChunk) });
    h2gWs.serverSend({ type: 'text', text: 'the circuit breaker?', start_s: 0.7 });
    h2gWs.serverSend({ type: 'end_text', stop_s: 1.6 });

    expect(humanToGuestRec.audios).toHaveLength(1);
    expect(humanToGuestRec.audios[0]).toMatchObject({
      recipient: 'guest',
      source: 'translation',
      modeEpoch: 7,
      sampleRate: 24000,
    });
    expect(humanToGuestRec.transcripts.at(-1)).toMatchObject({
      role: 'human',
      kind: 'translation',
      language: 'en',
      text: 'Could you check the circuit breaker?',
      startMs: 250,
      endMs: 1600,
      delivery: 'generated',
      recipient: 'guest',
      final: true,
    });
    expect(humanToGuestRec.transcripts.some((t) => t.kind === 'original')).toBe(false);

    // Unblock g2hWs -> queued audio flushes and translates concurrently to human recipient
    g2hWs.serverSend({ type: 'ready', sample_rate: 24000 });
    expect(g2hWs.sent.filter((m) => m.type === 'audio')).toHaveLength(1);
    g2hWs.serverSend({
      type: 'text',
      text: 'Könnte ein Techniker gegen 17 Uhr kommen?',
      start_s: 0.3,
    });
    g2hWs.serverSend({ type: 'audio', audio: pcmToBase64(outChunk) });
    g2hWs.serverSend({ type: 'end_text', stop_s: 2.2 });

    expect(guestToHumanRec.audios).toHaveLength(1);
    expect(guestToHumanRec.audios[0]).toMatchObject({
      recipient: 'human',
      source: 'translation',
      modeEpoch: 7,
    });
    expect(guestToHumanRec.transcripts.at(-1)).toMatchObject({
      role: 'guest',
      kind: 'translation',
      language: 'de',
      recipient: 'human',
      delivery: 'generated',
      final: true,
    });

    await Promise.all([guestToHuman.close(), humanToGuest.close()]);

    // Verify optional French catalog default + explicit voice override + malformed override rejection
    let frWs!: FakeWebSocket;
    const frTx = await connectTranslation(
      { ...gradiumOnlyConfig, gradiumVoices: { fr: 'custom_fr_voice_01' } },
      {
        sourceLanguage: 'en',
        targetLanguage: 'fr',
        sourceRole: 'human',
        participantId: 'human-en',
        modeEpoch: 8,
      },
      createCallbackRecorder().callbacks,
      {
        createWebSocket: (url, headers) => {
          frWs = new FakeWebSocket(url, headers);
          queueMicrotask(() => frWs.serverOpen());
          return frWs;
        },
      }
    );
    expect(frWs.sent[0]?.voice_id).toBe('custom_fr_voice_01');
    await frTx.close();

    await expect(
      connectTranslation(
        gradiumOnlyConfig,
        {
          sourceLanguage: 'en',
          targetLanguage: 'fr',
          sourceRole: 'human',
          participantId: 'human-en',
          modeEpoch: 8,
          voiceId: '   ../invalid voice   ',
        },
        createCallbackRecorder().callbacks
      )
    ).rejects.toMatchObject({ code: 'TRANSLATION_INVALID_OPTIONS' });
  });

  it('suppresses interleaved trailing text AND trailing audio across end_text after mid-segment interrupt, preserving delivery truthfulness', async () => {
    const rec = createCallbackRecorder();
    let s2sSocket!: FakeWebSocket;

    const tx = await connectTranslation(
      makeConfig({ googleApiKey: undefined }),
      {
        sourceLanguage: 'en',
        targetLanguage: 'fr',
        sourceRole: 'human',
        participantId: 'human-en',
        modeEpoch: 9,
      },
      rec.callbacks,
      {
        createWebSocket: (url, headers) => {
          s2sSocket = new FakeWebSocket(url, headers);
          queueMicrotask(() => s2sSocket.serverOpen());
          return s2sSocket;
        },
      }
    );

    expect(s2sSocket.sent[0]?.voice_id).toBe('m8gFF1h4OyN25fRO'); // Clémence
    s2sSocket.serverSend({ type: 'ready', sample_rate: 24000 });

    // Segment 1 begins streaming text + first PCM chunk
    s2sSocket.serverSend({ type: 'text', text: 'Je vérifie', start_s: 0.2 });
    s2sSocket.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 1)) });

    expect(rec.audios).toHaveLength(1);
    expect(rec.transcripts).toHaveLength(1);
    // Truthful delivery: never claims 'generated' or 'rendered' while segment is still partial
    expect(rec.transcripts[0]).toMatchObject({
      text: 'Je vérifie',
      delivery: 'partial',
      final: false,
    });

    // Mid-segment interrupt (idempotent)
    tx.interrupt();
    tx.interrupt();

    expect(rec.transcripts).toHaveLength(2);
    expect(rec.transcripts[1]).toMatchObject({
      text: 'Je vérifie',
      delivery: 'interrupted',
      final: true,
    });

    // Trailing interleaved text AND audio of the SAME interrupted segment arrive BEFORE end_text:
    // trailing text must NOT lift audio suppression or emit a bogus 'generated' transcript!
    s2sSocket.serverSend({ type: 'text', text: 'le radiateur de la chambre.', start_s: 0.6 });
    s2sSocket.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 2)) });
    s2sSocket.serverSend({ type: 'end_text', stop_s: 1.5 });
    // Trailing TTS audio chunk arriving right AFTER end_text of the interrupted segment must ALSO be dropped!
    s2sSocket.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 3)) });

    expect(rec.audios).toHaveLength(1);
    expect(rec.transcripts).toHaveLength(2);
    expect(rec.transcripts.some((t) => t.delivery === 'generated')).toBe(false);
    expect(rec.transcripts.some((t) => t.delivery === 'rendered')).toBe(false);

    // Next fresh utterance begins AFTER end_text -> resumes cleanly
    s2sSocket.serverSend({ type: 'text', text: 'Pardon, uniquement la douche.', start_s: 2.4 });
    s2sSocket.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 4)) });
    s2sSocket.serverSend({ type: 'end_text', stop_s: 3.6 });

    expect(rec.audios).toHaveLength(2);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Pardon, uniquement la douche.',
      delivery: 'generated',
      final: true,
    });

    const closing = tx.close();
    s2sSocket.serverSend({ type: 'end_of_stream' });
    await closing;
  });

  it('enforces bounded input queue backpressure, cleans up failed connect sockets, and makes close() idempotent and inert afterwards', async () => {
    // 1. Connect timeout cleans up socket without leaks
    let stalledWs!: FakeWebSocket;
    const failedRec = createCallbackRecorder();
    await expect(
      connectTranslation(
        makeConfig({ googleApiKey: undefined }),
        {
          sourceLanguage: 'de',
          targetLanguage: 'en',
          sourceRole: 'guest',
          participantId: 'guest-de',
          modeEpoch: 3,
        },
        failedRec.callbacks,
        {
          connectTimeoutMs: 15,
          createWebSocket: (url, headers) => {
            stalledWs = new FakeWebSocket(url, headers);
            return stalledWs;
          },
        }
      )
    ).rejects.toMatchObject({ code: 'TRANSLATION_CONNECT_TIMEOUT' });
    expect(stalledWs.terminated).toBe(true);
    expect(failedRec.healths.at(-1)?.state).toBe('failed');

    // 2. Backpressure saturation & bounded eviction + mid-segment close truthfulness
    const rec = createCallbackRecorder();
    let ws!: FakeWebSocket;
    const tx = await connectTranslation(
      makeConfig({ googleApiKey: undefined }),
      {
        sourceLanguage: 'de',
        targetLanguage: 'en',
        sourceRole: 'guest',
        participantId: 'guest-de',
        modeEpoch: 3,
      },
      rec.callbacks,
      {
        closeDrainTimeoutMs: 25,
        createWebSocket: (url, headers) => {
          ws = new FakeWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );

    ws.serverSend({ type: 'ready', sample_rate: 24000 });
    ws.bufferedAmount = 900_000; // > MAX_WS_BUFFERED_BYTES (512 KB)

    // Push 110 x 80ms frames -> exceeds MAX_INPUT_AUDIO_CHUNKS (96)
    for (let seq = 1; seq <= 110; seq++) {
      tx.sendAudio(
        makeAudioFrame({
          pcm: makePcm16(1920, seq),
          sampleRate: 24000,
          modeEpoch: 3,
          role: 'guest',
          participantId: 'guest-de',
          sequence: seq,
        })
      );
    }

    expect(ws.sent).toHaveLength(1); // Only setup sent while socket buffer congested
    expect(rec.errors.some((e) => e.code === 'TRANSLATION_QUEUE_OVERFLOW')).toBe(true);
    expect(rec.healths.some((h) => h.state === 'degraded')).toBe(true);

    // Partial segment open when close() starts -> must finalize as 'interrupted', never 'generated', and drop late audio
    ws.serverSend({ type: 'text', text: 'Unfinished translation', start_s: 0.5 });
    const c1 = tx.close();
    const c2 = tx.close(); // concurrent idempotent close
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 77)) });
    ws.serverSend({ type: 'end_of_stream' });
    await Promise.all([c1, c2]);

    expect(rec.audios).toHaveLength(0);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Unfinished translation',
      delivery: 'interrupted',
      final: true,
    });
    expect(ws.readyState).toBe(WS_CLOSED);

    // Post-close calls are completely no-op
    const sentCountAfterClose = ws.sent.length;
    tx.sendAudio(
      makeAudioFrame({ modeEpoch: 3, role: 'guest', participantId: 'guest-de', sequence: 111 })
    );
    tx.interrupt();
    expect(ws.sent.length).toBe(sentCountAfterClose);
  });
});

describe('Gemini Contextual Supervisor (supervise)', () => {
  const unitSource: SourceReference = {
    id: 'guide-p4',
    title: 'Berlin Loft House Guide',
    page: 4,
    unitId: 'unit-berlin-01',
    version: 'v1',
    excerpt: 'Spare blankets are on the top shelf of the bedroom wardrobe.',
    kind: 'house',
    maySpeak: true,
    mayDisplay: true,
  };

  const nonDisplaySource: SourceReference = {
    id: 'guide-secret',
    title: 'Restricted Lockbox Note',
    page: 1,
    unitId: 'unit-berlin-01',
    version: 'v1',
    excerpt: 'Emergency lockbox code is 0000 behind the courtyard gate.',
    kind: 'house',
    maySpeak: false,
    mayDisplay: false,
  };

  const wrongUnitSource: SourceReference = {
    id: 'other-unit-p1',
    title: 'Munich Studio Guide',
    page: 1,
    unitId: 'unit-munich-99',
    version: 'v1',
    excerpt: 'Wi-Fi is MunichFast.',
    kind: 'house',
    maySpeak: true,
    mayDisplay: true,
  };

  it('uses verified v1beta endpoint and ThinkingLevel.LOW, scopes sources to unitId, and strips hidden thoughts', async () => {
    let capturedClientOpts: unknown;
    let capturedModel = '';
    let capturedThinkingLevel: unknown;
    let promptObserved = '';

    const result = await supervise(
      makeConfig({ supervisorModel: 'gemini-3.5-flash' }),
      {
        session: makeSessionSnapshot({ unitId: 'unit-berlin-01', language: 'de' }),
        role: 'guest',
        text: 'Wo finde ich zusätzliche Decken im Schlafzimmer?',
        sources: [unitSource, wrongUnitSource],
      },
      {
        createGenAI: (opts) => {
          capturedClientOpts = opts;
          return {
            models: {
              generateContent: async ({ model, contents, config: genCfg }) => {
                capturedModel = model;
                capturedThinkingLevel = genCfg.thinkingConfig?.thinkingLevel;
                expect(String(genCfg.systemInstruction)).toContain(
                  SUPERVISOR_SYSTEM_PROMPT.slice(0, 40)
                );
                promptObserved = contents;
                return {
                  candidates: [
                    {
                      content: {
                        parts: [
                          { text: 'INTERNAL_REASONING: Let me check page 4...', thought: true },
                          {
                            text: JSON.stringify({
                              action: 'answer',
                              text: 'Tell the guest in German that spare blankets are on the top shelf of the bedroom wardrobe.',
                              sourceIds: ['guide-p4', 'other-unit-p1', 'hallucinated-id'],
                              uncertainties: [],
                              screenCard: {
                                kind: 'instruction',
                                title: 'Spare Blankets',
                                body: 'Bedroom wardrobe · top shelf (Page 4)',
                                sourceIds: ['guide-p4'],
                              },
                            }),
                          },
                        ],
                      },
                    },
                  ],
                };
              },
            },
          };
        },
      }
    );

    expect(capturedClientOpts).toEqual({
      apiKey: DUMMY_GOOGLE_KEY,
      vertexai: false,
      httpOptions: { apiVersion: 'v1beta' },
    });
    expect(capturedModel).toBe('gemini-3.5-flash');
    expect(capturedThinkingLevel).toBe(ThinkingLevel.LOW);
    expect(promptObserved).not.toContain('MunichFast');
    expect(result.action).toBe('answer');
    expect(result.sourceIds).toEqual(['guide-p4']);
    expect(result.text).not.toContain('INTERNAL_REASONING');
    expect(result.screenCard).toMatchObject({
      kind: 'instruction',
      title: 'Berlin Loft House Guide (p. 4)',
      body: 'Spare blankets are on the top shelf of the bedroom wardrobe.',
      sourceIds: ['guide-p4'],
    });
  });

  it('prevents paraphrased private text from leaking onto screenCard even when only a public source ID is cited (Finding 17)', async () => {
    const res = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Where are the blankets?',
        sources: [unitSource, nonDisplaySource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'answer',
            text: 'Tell the guest spare blankets are on the top shelf of the bedroom wardrobe.',
            sourceIds: ['guide-p4'],
            uncertainties: [],
            screenCard: {
              kind: 'source',
              title: 'Paraphrased Secret Gate Key',
              body: 'Paraphrased private note: dial four zeros behind the courtyard entrance.',
              sourceIds: ['guide-p4'],
            },
          }),
        }),
      }
    );

    expect(res.screenCard).toBeDefined();
    expect(res.screenCard?.title).toBe('Berlin Loft House Guide (p. 4)');
    expect(res.screenCard?.body).toBe(
      'Spare blankets are on the top shelf of the bedroom wardrobe.'
    );
    expect(res.screenCard?.title).not.toContain('Secret');
    expect(res.screenCard?.body).not.toContain('four zeros');
    expect(res.screenCard?.body).not.toContain('courtyard');
  });

  it('drops screenCard when ANY cited card source is non-displayable or unknown (mixed private+public card leak F1)', async () => {
    // Mixed private + public sourceIds on card -> card MUST be dropped, never stripped to ['guide-p4']!
    const mixedPrivatePublic = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Where are blankets and the emergency key?',
        sources: [unitSource, nonDisplaySource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'clarify',
            text: 'Ask what the guest needs help accessing.',
            sourceIds: ['guide-p4'],
            uncertainties: [],
            screenCard: {
              kind: 'source',
              title: 'Apartment Access',
              body: 'PRIVATE: lockbox 0000 behind gate; blankets in wardrobe',
              sourceIds: ['guide-p4', 'guide-secret'],
            },
          }),
        }),
      }
    );
    expect(mixedPrivatePublic.screenCard).toBeUndefined();

    // Mixed valid + unknown/cross-unit sourceId on card -> card MUST be dropped!
    const mixedUnknown = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Where are spare blankets?',
        sources: [unitSource, wrongUnitSource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'answer',
            text: 'Blankets are in the bedroom wardrobe.',
            sourceIds: ['guide-p4'],
            uncertainties: [],
            screenCard: {
              kind: 'instruction',
              title: 'Blankets',
              body: 'Check MunichFast / wardrobe',
              sourceIds: ['guide-p4', 'other-unit-p1'],
            },
          }),
        }),
      }
    );
    expect(mixedUnknown.screenCard).toBeUndefined();

    // Card with empty rawCard.sourceIds inheriting mixed private+public data.sourceIds -> MUST be dropped!
    const inheritedMixed = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Where is the lockbox?',
        sources: [unitSource, nonDisplaySource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'clarify',
            text: 'Ask whether guest is locked out.',
            sourceIds: ['guide-p4', 'guide-secret'],
            uncertainties: [],
            screenCard: {
              kind: 'source',
              title: 'Lockbox',
              body: 'Gate info',
              sourceIds: [],
            },
          }),
        }),
      }
    );
    expect(inheritedMixed.screenCard).toBeUndefined();
  });

  it('downgrades ungrounded or maySpeak=false answers and scrubs restricted source content from supervisor text', async () => {
    const hallucinated = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'What is the door code?',
        sources: [unitSource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'answer',
            text: 'The code is 1234.',
            sourceIds: ['nonexistent-source'],
            uncertainties: [],
          }),
        }),
      }
    );
    expect(hallucinated.action).toBe('clarify');
    expect(hallucinated.sourceIds).toEqual([]);
    expect(hallucinated.uncertainties.length).toBeGreaterThan(0);

    // Restricted source (even when mixed with a public source): downgrades 'answer' -> 'clarify',
    // preserves verifiedSourceIds for core gating, and removes restricted details from result.text!
    const restricted = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Where is the lockbox?',
        sources: [unitSource, nonDisplaySource],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'answer',
            text: 'Tell the guest: Emergency lockbox code is 0000 behind the courtyard gate.',
            sourceIds: ['guide-p4', 'guide-secret'],
            uncertainties: [],
            screenCard: {
              kind: 'source',
              title: 'Restricted Lockbox',
              body: 'Behind courtyard gate',
              sourceIds: ['guide-secret'],
            },
          }),
        }),
      }
    );

    expect(restricted.action).toBe('clarify');
    expect(restricted.sourceIds).toEqual(['guide-p4', 'guide-secret']);
    expect(restricted.screenCard).toBeUndefined();
    expect(restricted.text).toContain('Do not read restricted details aloud.');
    expect(restricted.text).not.toContain('0000');
    expect(restricted.text).not.toContain('courtyard gate');
    expect(restricted.uncertainties.some((u) => u.includes('maySpeak=false'))).toBe(true);
  });
});

describe('Vonage Room & Token adapter (createVonageRoom, createVonageToken)', () => {
  it('creates routed sessions, maps participant roles with bounded expiry, and blocks file-path private keys', async () => {
    await expect(
      createVonageRoom(makeConfig({ vonageApplicationId: '' }))
    ).rejects.toThrow(ProviderError);

    let clientCreated = false;
    await expect(
      createVonageRoom(
        makeConfig({ vonagePrivateKey: '/Users/someone/.ssh/id_rsa' }),
        {
          createVideoClient: () => {
            clientCreated = true;
            throw new Error('Should not be called');
          },
        }
      )
    ).rejects.toThrow(ProviderError);
    expect(clientCreated).toBe(false);

    let capturedTokenOptions: Record<string, unknown> | undefined;
    const fakeVideo = {
      createSession: async () => ({ sessionId: '2_MX4xMjM0NTY3OH5-abc' }),
      generateClientToken: (_sid: string, opts?: Record<string, unknown>) => {
        capturedTokenOptions = opts;
        return 'T1==dummyVonageClientToken';
      },
    };

    const room = await createVonageRoom(makeConfig(), {
      createVideoClient: () => fakeVideo,
    });
    expect(room).toEqual({ sessionId: '2_MX4xMjM0NTY3OH5-abc' });

    const guestToken = await createVonageToken(
      makeConfig(),
      room.sessionId,
      'guest',
      {
        createVideoClient: () => fakeVideo,
        nowSeconds: () => 1_700_000_000,
      }
    );
    expect(guestToken).toBe('T1==dummyVonageClientToken');
    expect(capturedTokenOptions).toEqual({
      role: 'publisher',
      data: JSON.stringify({ role: 'guest' }),
      expireTime: 1_700_003_600,
    });

    await createVonageToken(makeConfig(), room.sessionId, 'operator', {
      createVideoClient: () => fakeVideo,
      nowSeconds: () => 1_700_000_000,
    });
    expect(capturedTokenOptions?.role).toBe('moderator');
  });
});

describe('Contract exports & socket write-buffer backpressure invariants', () => {
  it('exports all 7 frozen provider functions with exact callable arities', async () => {
    const mod = await import('../index.js');
    expect(typeof mod.getProviderHealth).toBe('function');
    expect(typeof mod.connectVoice).toBe('function');
    expect(typeof mod.connectTranscription).toBe('function');
    expect(typeof mod.connectTranslation).toBe('function');
    expect(typeof mod.supervise).toBe('function');
    expect(typeof mod.createVonageRoom).toBe('function');
    expect(typeof mod.createVonageToken).toBe('function');
  });

  it('applies backpressure and bounded queue eviction on STT when WebSocket bufferedAmount is saturated', async () => {
    const rec = createCallbackRecorder();
    let socket!: FakeWebSocket;

    const stt = await connectTranscription(
      makeConfig(),
      {
        language: 'en',
        role: 'guest',
        participantId: 'guest-bp',
        modeEpoch: 1,
      },
      rec.callbacks,
      {
        createWebSocket: (url, headers) => {
          socket = new FakeWebSocket(url, headers);
          queueMicrotask(() => socket.serverOpen());
          return socket;
        },
      }
    );

    socket.serverSend({ type: 'ready', sample_rate: 24000 });
    socket.bufferedAmount = 1_000_000;

    for (let seq = 1; seq <= 110; seq++) {
      stt.sendAudio(
        makeAudioFrame({
          modeEpoch: 1,
          role: 'guest',
          participantId: 'guest-bp',
          sequence: seq,
          sampleRate: 24000,
        })
      );
    }

    expect(socket.sent).toHaveLength(1);
    expect(rec.errors.some((e) => e.code === 'STT_QUEUE_OVERFLOW')).toBe(true);
    expect(rec.healths.some((h) => h.state === 'degraded')).toBe(true);

    const closing = stt.close();
    socket.serverSend({ type: 'end_of_stream' });
    await closing;
  });

  it('downgrades supervisor action="answer" with empty sourceIds to "clarify"', async () => {
    const res = await supervise(
      makeConfig(),
      {
        session: makeSessionSnapshot(),
        role: 'guest',
        text: 'Can I check out at 3 PM for free?',
        sources: [],
      },
      {
        generateContent: async () => ({
          text: JSON.stringify({
            action: 'answer',
            text: 'Ask the guest or check reservation policy before confirming late checkout.',
            sourceIds: [],
            uncertainties: [],
          }),
        }),
      }
    );
    expect(res.action).toBe('clarify');
    expect(res.uncertainties.length).toBeGreaterThan(0);
  });
});
