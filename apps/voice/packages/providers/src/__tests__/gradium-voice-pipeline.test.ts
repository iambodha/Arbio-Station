import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioInput,
  Guidance,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  TranscriptItem,
  VoiceContextRequest,
  VoiceToolRequest,
} from '@arbio-station/voice-contracts';
import {
  GRADIUM_OUTPUT_PCM_FORMAT,
  GRADIUM_TARGET_VOICES,
  ProviderError,
  SentenceChunker,
  WS_CLOSED,
  WS_OPEN,
  computePcm16Rms,
  connectGradiumTts,
  connectGradiumVoicePipeline,
  connectVoice,
  getProviderHealth,
  pcmToBase64,
  resolveGradiumTtsVoiceId,
  sanitizeForSpokenTts,
  type GradiumLlmStreamChunk,
  type GradiumPipelineMetric,
  type WebSocketLike,
} from '../index.js';
import { MAX_WS_BUFFERED_BYTES } from '../ws-transport.js';

const DUMMY_GOOGLE_KEY = 'AIzaSyDummyGradiumPipelineKey987654321';
const DUMMY_GRADIUM_KEY = 'gd_test_gradium_pipeline_secret_556677';

it('forwards Gradium speech to central without starting a competing local reply', async () => {
  const rec = createRecorder();
  let stt!: ProviderCallbacks;
  const generate = vi.fn();
  const voice = await connectGradiumVoicePipeline(makePipelineConfig({ centralAuthority: true }), 'en', 0, rec.callbacks, {
    connectTranscription: async (_config, _options, callbacks) => {
      stt = callbacks;
      return { sendAudio() {}, interrupt() {}, async close() {} };
    },
    generateContentStream: generate,
  });
  try {
    stt.onTranscript({ participantId: 'guest', role: 'guest', kind: 'original', language: 'en', text: 'The heating is broken.', sourceIds: [], delivery: 'received', provider: 'gradium-stt', modeEpoch: 0, final: true });
    await Promise.resolve();
    expect(rec.transcripts.filter(item => item.kind === 'original')).toHaveLength(1);
    expect(generate).not.toHaveBeenCalled();
    expect(rec.audios).toHaveLength(0);
  } finally { await voice.close(); }
});

function makePipelineConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    googleApiKey: DUMMY_GOOGLE_KEY,
    liveModel: 'gemini-3.8-live',
    supervisorModel: 'gemini-3.5-flash',
    translationModel: 'gradium-s2s',
    gradiumApiKey: DUMMY_GRADIUM_KEY,
    gradiumUrl: 'https://api.gradium.ai',
    publicBaseUrl: 'http://127.0.0.1:3001',
    voicePipeline: 'gradium',
    gradiumLlmModel: 'gemini-2.5-flash',
    ...overrides,
  };
}

function makePcm16(sampleCount: number, amplitude = 4_000): Uint8Array {
  const bytes = new Uint8Array(sampleCount * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i += 1) {
    const val = i % 2 === 0 ? amplitude : -amplitude;
    view.setInt16(i * 2, val, true);
  }
  return bytes;
}

class FakeWebSocket extends EventEmitter implements WebSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly sent: Array<Record<string, unknown>> = [];
  onSendHook?: (payload: Record<string, unknown>, sock: FakeWebSocket) => void;

  constructor(url: string, headers: Record<string, string>) {
    super();
    this.url = url;
    this.headers = headers;
  }

  send(data: string): void {
    if (this.readyState !== WS_OPEN) throw new Error('WebSocket is not open');
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSendHook?.(parsed, this);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    this.emit('close', code, Buffer.from(reason, 'utf8'));
  }

  terminate(): void {
    this.close(1006, 'terminated');
  }

  serverOpen(): void {
    this.readyState = WS_OPEN;
    this.emit('open');
  }

  serverSend(payload: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'));
  }

  serverError(err: Error): void {
    this.emit('error', err);
  }
}

function createRecorder(extra: Partial<ProviderCallbacks> = {}) {
  const transcripts: Array<Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>> = [];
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
  let interruptedCount = 0;
  let outputCompleteCount = 0;

  const callbacks: ProviderCallbacks = {
    onTranscript: (item) => transcripts.push(item),
    onAudio: (audio) => audios.push(audio),
    onHealth: (health) => healths.push(health),
    onError: (err) => errors.push(err),
    onInterrupted: () => {
      interruptedCount += 1;
    },
    onOutputComplete: () => {
      outputCompleteCount += 1;
    },
    ...extra,
  };

  return {
    callbacks,
    transcripts,
    audios,
    healths,
    errors,
    interruptedCount: () => interruptedCount,
    outputCompleteCount: () => outputCompleteCount,
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('SentenceChunker & spoken TTS sanitizer', () => {
  it('strips markdown, inline code ticks, and raw URLs while preserving natural punctuation', () => {
    const cleaned = sanitizeForSpokenTts(
      '**Heating tip:** Check `valve 2` at https://arbio.example/guide and [the guide](https://arbio.example/help).'
    );
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('`');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).toContain('Heating tip:');
    expect(cleaned).toContain('the guide.');
  });

  it('flushes opening clauses early for low TTFA and protects decimals, times, and abbreviations', () => {
    const chunker = new SentenceChunker({ firstClauseMinChars: 24, maxChunkChars: 120 });

    // Decimal (21.5) and abbreviation (Dr.) must NOT trigger premature splits
    expect(chunker.push('Set thermostat to 21.5 degrees with Dr. Weber at 15:30')).toEqual([]);
    // Sentence terminator + trailing space flushes cleanly
    const first = chunker.push('. Then wait five minutes! ');
    expect(first).toEqual([
      'Set thermostat to 21.5 degrees with Dr. Weber at 15:30.',
      'Then wait five minutes!',
    ]);
    expect(chunker.flush()).toEqual([]);

    // Opening clause flush on comma after >= 24 chars
    chunker.reset();
    const clause = chunker.push('Sure thing, I checked the apartment manual, and ');
    expect(clause[0]).toBe('Sure thing, I checked the apartment manual,');
    expect(chunker.flush()).toEqual(['and']);
  });
});

describe('Gradium Streaming TTS adapter (connectGradiumTts)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends canonical setup (pcm_24000 + language voice), streams text/audio, tracks TTFA, and drains cleanly', async () => {
    let nowMs = 1_000;
    let ws!: FakeWebSocket;
    const audios: Uint8Array[] = [];
    const ttfaValues: number[] = [];
    const wordTimestamps: Array<{ text: string; startMs?: number; stopMs?: number }> = [];
    const errors: Array<{ code: string; message: string }> = [];
    let completed = 0;

    const tts = await connectGradiumTts(
      makePipelineConfig(),
      { language: 'de', modeEpoch: 3 },
      {
        onAudio: (chunk) => {
          expect(chunk.sampleRate).toBe(24_000);
          expect(chunk.modeEpoch).toBe(3);
          expect(chunk.recipient).toBe('guest');
          expect(chunk.source).toBe('arbio-station');
          audios.push(chunk.pcm);
        },
        onFirstAudio: (ms) => ttfaValues.push(ms),
        onWordTimestamp: (entry) => wordTimestamps.push(entry),
        onError: (err) => errors.push(err),
        onComplete: () => {
          completed += 1;
        },
      },
      {
        now: () => nowMs,
        createWebSocket: (url, headers) => {
          ws = new FakeWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );

    expect(ws.url).toBe('wss://api.gradium.ai/api/speech/tts');
    expect(ws.headers['x-api-key']).toBe(DUMMY_GRADIUM_KEY);
    expect(ws.sent[0]).toEqual({
      type: 'setup',
      model_name: 'default',
      voice_id: GRADIUM_TARGET_VOICES.de,
      output_format: GRADIUM_OUTPUT_PCM_FORMAT,
      json_config: { rewrite_rules: 'de' },
    });

    // Queue text before ready -> drains immediately upon ready
    expect(tts.sendText('Hallo, ich helfe Ihnen sofort.')).toBe(true);
    expect(ws.sent.filter((m) => m.type === 'text')).toHaveLength(0);

    ws.serverSend({ type: 'ready', sample_rate: 24000 });
    expect(ws.sent.filter((m) => m.type === 'text')).toEqual([
      { type: 'text', text: 'Hallo, ich helfe Ihnen sofort.' },
    ]);

    nowMs += 42;
    const pcmChunk = makePcm16(480, 2_000);
    ws.serverSend({ type: 'audio', audio: pcmToBase64(pcmChunk) });
    ws.serverSend({ type: 'text', text: 'Hallo', start_s: 0.05, stop_s: 0.35 });

    expect(audios).toHaveLength(1);
    expect(ttfaValues).toEqual([42]);
    expect(wordTimestamps).toEqual([{ text: 'Hallo', startMs: 50, stopMs: 350 }]);

    const finishing = tts.finish();
    expect(ws.sent.at(-1)).toEqual({ type: 'end_of_stream' });
    ws.serverSend({ type: 'end_of_stream' });
    await finishing;

    expect(completed).toBe(1);
    expect(errors).toEqual([]);
    expect(ws.readyState).toBe(WS_CLOSED);
  });

  it('handles socket backpressure drain, synchronous cancel() suppression, connect timeout, and API key redaction', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    // 1. Backpressure + synchronous cancel() leaves zero leaked timers or post-cancel audio
    let ws!: FakeWebSocket;
    const audios: Uint8Array[] = [];
    const errors: Array<{ code: string; message: string }> = [];
    const tts = await connectGradiumTts(
      makePipelineConfig(),
      { language: 'fr', modeEpoch: 1 },
      {
        onAudio: (c) => audios.push(c.pcm),
        onError: (e) => errors.push(e),
      },
      {
        queueDrainIntervalMs: 30,
        createWebSocket: (url, headers) => {
          ws = new FakeWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );
    ws.serverSend({ type: 'ready', sample_rate: 24000 });
    ws.bufferedAmount = MAX_WS_BUFFERED_BYTES + 32_000;
    tts.sendText('Bonjour, je vérifie tout de suite.');
    expect(ws.sent.filter((m) => m.type === 'text')).toHaveLength(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    ws.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(30);
    expect(ws.sent.filter((m) => m.type === 'text')).toHaveLength(1);

    // Synchronous cancel immediately blocks any late audio and clears every timer
    tts.cancel();
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(240)) });
    expect(audios).toHaveLength(0);
    expect(ws.readyState).toBe(WS_CLOSED);
    expect(vi.getTimerCount()).toBe(0);

    // 2. Server error scrubs gradiumApiKey
    let errWs!: FakeWebSocket;
    const errList: Array<{ code: string; message: string }> = [];
    await connectGradiumTts(
      makePipelineConfig(),
      { language: 'en', modeEpoch: 1 },
      {
        onAudio: () => undefined,
        onError: (e) => errList.push(e),
      },
      {
        createWebSocket: (url, headers) => {
          errWs = new FakeWebSocket(url, headers);
          queueMicrotask(() => errWs.serverOpen());
          return errWs;
        },
      }
    );
    errWs.serverSend({
      type: 'error',
      code: 401,
      message: `Unauthorized key ${DUMMY_GRADIUM_KEY}`,
    });
    expect(errList).toHaveLength(1);
    expect(errList[0]?.code).toBe('TTS_STREAM_ERROR');
    expect(errList[0]?.message).not.toContain(DUMMY_GRADIUM_KEY);
    expect(vi.getTimerCount()).toBe(0);

    // 3. Connect timeout fails cleanly
    const timeoutPromise = connectGradiumTts(
      makePipelineConfig(),
      { language: 'en', modeEpoch: 1 },
      { onAudio: () => undefined, onError: () => undefined },
      {
        connectTimeoutMs: 100,
        createWebSocket: (url, headers) => new FakeWebSocket(url, headers),
      }
    );
    const assertion = expect(timeoutPromise).rejects.toThrow(ProviderError);
    await vi.advanceTimersByTimeAsync(120);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);

    // 4. Invalid voice_id override rejected fail-closed
    expect(() => resolveGradiumTtsVoiceId(makePipelineConfig(), 'en', '../evil voice')).toThrow(
      ProviderError
    );
  });
});

describe('Feature-flagged Gradium Cascaded Voice Pipeline (STT -> Gemini Flash -> TTS)', () => {
  it('keeps default connectVoice on Gemini Live untouched unless voicePipeline === "gradium"', async () => {
    const rec = createRecorder();
    let liveConnected = false;

    const conn = await connectVoice(
      makePipelineConfig({ voicePipeline: undefined }),
      'en',
      0,
      rec.callbacks,
      {
        connectLiveSession: async () => {
          liveConnected = true;
          return {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            close: () => undefined,
          };
        },
      }
    );
    expect(liveConnected).toBe(true);
    await conn.close();

    // Health check reports Gemini Live by default and Gradium Cascaded Voice when flagged
    const defaultHealth = getProviderHealth(makePipelineConfig({ voicePipeline: undefined }));
    expect(defaultHealth.find((h) => h.id === 'gemini-voice')?.state).toBe('ready');
    expect(defaultHealth.find((h) => h.id === 'gradium-voice')).toBeUndefined();

    const gradiumHealth = getProviderHealth(makePipelineConfig({ voicePipeline: 'gradium' }));
    expect(gradiumHealth.find((h) => h.id === 'gradium-voice')?.state).toBe('ready');
    expect(gradiumHealth.find((h) => h.id === 'gradium-voice')?.detail).toContain('gemini-2.5-flash');
  });

  it('streams Gradium ASR -> Gemini Flash LLM -> Gradium TTS in parallel (audio emits before LLM finishes)', async () => {
    const rec = createRecorder();
    const metrics: GradiumPipelineMetric[] = [];
    let asrWs!: FakeWebSocket;
    const ttsSockets: FakeWebSocket[] = [];
    let releaseSecondLlmToken!: () => void;
    const secondTokenGate = new Promise<void>((resolve) => {
      releaseSecondLlmToken = resolve;
    });

    const voice = await connectGradiumVoicePipeline(
      makePipelineConfig(),
      'en',
      2,
      rec.callbacks,
      {
        onMetric: (m) => metrics.push(m),
        transcriptionDeps: {
          createWebSocket: (url, headers) => {
            asrWs = new FakeWebSocket(url, headers);
            queueMicrotask(() => asrWs.serverOpen());
            return asrWs;
          },
        },
        ttsDeps: {
          eosDrainTimeoutMs: 50,
          createWebSocket: (url, headers) => {
            const sock = new FakeWebSocket(url, headers);
            ttsSockets.push(sock);
            sock.onSendHook = (msg) => {
              if (msg.type === 'text') {
                // Simulate sub-50ms Gradium streaming audio immediately on first sentence!
                sock.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(480, 1_500)) });
              } else if (msg.type === 'end_of_stream') {
                sock.serverSend({ type: 'end_of_stream' });
              }
            };
            queueMicrotask(() => {
              sock.serverOpen();
              sock.serverSend({ type: 'ready', sample_rate: 24000 });
            });
            return sock;
          },
        },
        generateContentStream: async () => ({
          async *[Symbol.asyncIterator](): AsyncIterator<GradiumLlmStreamChunk> {
            // Hidden thought part MUST be stripped (never spoken or captioned)
            yield {
              candidates: [
                {
                  content: {
                    parts: [{ thought: true, text: 'Internal chain of thought never spoken' }],
                  },
                },
              ],
            };
            // First complete sentence arrives immediately
            yield {
              candidates: [
                {
                  content: {
                    parts: [{ text: 'I hear the heating is off. ' }],
                  },
                },
              ],
            };
            // Pause LLM before generating second sentence so we prove TTS audio already started!
            await secondTokenGate;
            yield {
              candidates: [
                {
                  content: {
                    parts: [{ text: 'Let me check the boiler guide right now.' }],
                  },
                },
              ],
            };
          },
        }),
      }
    );

    asrWs.serverSend({ type: 'ready' });

    // 1. Feed 16 kHz guest PCM16 frame -> auto-resampled to 24 kHz for Gradium ASR
    const frame: AudioInput = {
      pcm: makePcm16(320, 600),
      sampleRate: 16000,
      sequence: 1,
      modeEpoch: 2,
      participantId: 'guest-1',
      role: 'guest',
    };
    voice.sendAudio(frame);
    expect(asrWs.sent.some((m) => m.type === 'audio')).toBe(true);

    // 2. Gradium ASR commits final guest utterance
    asrWs.serverSend({ type: 'text', text: 'The heating is completely cold.', start_s: 0.1 });
    asrWs.serverSend({ type: 'end_text', stop_s: 1.4 });

    await flushMicrotasks();

    // 3. PROVE TRUE PIPELINE PARALLELISM: first 24 kHz TTS audio arrived BEFORE LLM emitted sentence 2!
    expect(ttsSockets).toHaveLength(1);
    expect(rec.audios.length).toBeGreaterThanOrEqual(1);
    expect(rec.audios[0]?.sampleRate).toBe(24_000);
    expect(rec.audios[0]?.source).toBe('arbio-station');
    expect(rec.outputCompleteCount()).toBe(0);

    // 4. Release sentence 2 -> complete turn cleanly
    releaseSecondLlmToken();
    await flushMicrotasks(12);

    const finalAssistant = rec.transcripts.find((t) => t.kind === 'assistant' && t.final);
    expect(finalAssistant?.text).toBe(
      'I hear the heating is off. Let me check the boiler guide right now.'
    );
    expect(finalAssistant?.text).not.toContain('Internal chain of thought');
    expect(rec.audios).toHaveLength(2);
    expect(rec.outputCompleteCount()).toBe(1);
    expect(metrics.some((m) => m.kind === 'stt_to_llm_first_token')).toBe(true);
    expect(metrics.some((m) => m.kind === 'speech_end_to_first_audio')).toBe(true);

    const closing = voice.close();
    asrWs.serverSend({ type: 'end_of_stream' });
    await closing;
  });

  it('executes real Gemini Flash tool calls, switches Gradium TTS voice dynamically on language change, and supports barge-in', async () => {
    const contextRequests: VoiceContextRequest[] = [];
    const toolRequests: VoiceToolRequest[] = [];
    let asrWs!: FakeWebSocket;
    const ttsSockets: FakeWebSocket[] = [];
    let llmCallIndex = 0;

    let voice!: Awaited<ReturnType<typeof connectGradiumVoicePipeline>>;
    const rec = createRecorder({
      onContextRequest: (req) => {
        contextRequests.push(req);
        queueMicrotask(() => {
          voice.provideContext?.(req.id, {
            status: 'ok',
            retryable: false,
            message: 'Approved house guide matched.',
            sources: [
              {
                id: 'src-boiler-1',
                title: 'Boiler Reset',
                unitId: 'kastanienhof-3b',
                version: 'v1',
                excerpt: 'Press the reset button under the panel for 3 seconds.',
                kind: 'house',
                maySpeak: true,
                mayDisplay: true,
              },
            ],
          });
        });
      },
      onToolRequest: (req) => {
        toolRequests.push(req);
        queueMicrotask(() => {
          voice.provideToolResult?.(req.id, {
            status: 'ok',
            retryable: false,
            message: 'Approved apartment source found.',
            sources: [
              {
                id: 'src-boiler-1',
                title: 'Boiler Reset',
                unitId: 'kastanienhof-3b',
                version: 'v1',
                excerpt: 'Press the reset button under the panel for 3 seconds.',
                kind: 'house',
                maySpeak: true,
                mayDisplay: true,
              },
            ],
          });
        });
      },
    });

    let stallBargeInResolve!: () => void;
    const bargeInStall = new Promise<void>((resolve) => {
      stallBargeInResolve = resolve;
    });

    voice = await connectGradiumVoicePipeline(
      makePipelineConfig(),
      'en',
      5,
      rec.callbacks,
      {
        bargeInRmsThreshold: 0.05,
        bargeInConsecutiveFrames: 2,
        transcriptionDeps: {
          createWebSocket: (url, headers) => {
            asrWs = new FakeWebSocket(url, headers);
            queueMicrotask(() => asrWs.serverOpen());
            return asrWs;
          },
        },
        ttsDeps: {
          eosDrainTimeoutMs: 50,
          createWebSocket: (url, headers) => {
            const sock = new FakeWebSocket(url, headers);
            ttsSockets.push(sock);
            sock.onSendHook = (msg) => {
              if (msg.type === 'text') {
                sock.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(240, 1_000)) });
              } else if (msg.type === 'end_of_stream') {
                sock.serverSend({ type: 'end_of_stream' });
              }
            };
            queueMicrotask(() => {
              sock.serverOpen();
              sock.serverSend({ type: 'ready', sample_rate: 24000 });
            });
            return sock;
          },
        },
        generateContentStream: async ({ config }) => {
          llmCallIndex += 1;
          const callNum = llmCallIndex;
          return {
            async *[Symbol.asyncIterator](): AsyncIterator<GradiumLlmStreamChunk> {
              if (callNum === 1) {
                // Round 1: Gemini Flash invokes get_unit_context
                yield {
                  functionCalls: [
                    { id: 'fc-boiler-1', name: 'get_unit_context', args: { query: 'boiler reset' } },
                  ],
                };
                return;
              }
              if (callNum === 2) {
                // Round 2: Grounded spoken German answer after tool result
                yield { text: 'Drücken Sie die Reset-Taste drei Sekunden lang.' };
                return;
              }
              // Turn 2: slow response that guest will interrupt via acoustic barge-in
              yield { text: 'Sure, here is a long explanation about Berlin transit. ' };
              await Promise.race([
                bargeInStall,
                new Promise<void>((resolve) => {
                  config.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
                }),
              ]);
              yield { text: 'This trailing clause must NEVER be spoken after barge-in.' };
            },
          };
        },
      }
    );

    asrWs.serverSend({ type: 'ready' });

    // Seed guidance & prior history before speaking
    const guidance: Guidance = {
      id: 'g-1',
      sessionId: 'ses-1',
      basedOnVersion: 1,
      modeEpoch: 5,
      action: 'answer',
      text: 'Mention boiler panel carefully.',
      sourceIds: ['src-boiler-1'],
      uncertainties: [],
      createdAt: '2026-11-29T12:00:00Z',
      status: 'applied',
    };
    voice.guide(guidance);
    voice.restoreContext?.([
      {
        id: 't-prev',
        sessionId: 'ses-1',
        participantId: 'guest-1',
        role: 'guest',
        kind: 'original',
        language: 'de',
        text: 'Hallo!',
        timestamp: '2026-11-29T11:59:00Z',
        sourceIds: [],
        revision: 1,
        delivery: 'received',
        provider: 'gradium-stt',
        modeEpoch: 5,
        final: true,
      },
    ]);

    // Guest speaks German -> Gradium ASR detects 'de', tool runs, TTS selects German Carlotta voice!
    asrWs.serverSend({
      type: 'text',
      text: 'Wie starte ich die Heizung neu?',
      language: 'de',
      start_s: 0.1,
    });
    asrWs.serverSend({ type: 'end_text', stop_s: 1.5 });
    await flushMicrotasks(16);

    expect(toolRequests).toHaveLength(1);
    expect(toolRequests[0]?.name).toBe('get_unit_context');
    expect(contextRequests).toHaveLength(0);
    expect(ttsSockets[0]?.sent[0]).toMatchObject({
      type: 'setup',
      voice_id: GRADIUM_TARGET_VOICES.de,
      output_format: GRADIUM_OUTPUT_PCM_FORMAT,
    });
    const groundedReply = rec.transcripts.find(
      (t) => t.kind === 'assistant' && t.final && t.delivery === 'generated'
    );
    expect(groundedReply?.sourceIds).toEqual(['src-boiler-1']);

    // Turn 2: Guest triggers acoustic barge-in with 2 loud frames during active assistant reply!
    voice.sendText('Tell me about Berlin transit');
    await flushMicrotasks();
    expect(ttsSockets).toHaveLength(2);
    const loudPcm = makePcm16(480, 12_000);
    expect(computePcm16Rms(loudPcm)).toBeGreaterThan(0.3);

    voice.sendAudio({
      pcm: loudPcm,
      sampleRate: 24000,
      sequence: 1,
      modeEpoch: 5,
      participantId: 'guest-1',
      role: 'guest',
    });
    voice.sendAudio({
      pcm: loudPcm,
      sampleRate: 24000,
      sequence: 2,
      modeEpoch: 5,
      participantId: 'guest-1',
      role: 'guest',
    });

    await flushMicrotasks();
    expect(rec.interruptedCount()).toBe(1);
    expect(ttsSockets[1]?.readyState).toBe(WS_CLOSED);
    expect(
      rec.transcripts.some(
        (t) => t.kind === 'assistant' && t.final && t.delivery === 'interrupted'
      )
    ).toBe(true);
    expect(
      rec.transcripts.some((t) => t.text.includes('must NEVER be spoken'))
    ).toBe(false);

    stallBargeInResolve();
    const closing = voice.close();
    asrWs.serverSend({ type: 'end_of_stream' });
    await closing;
  });
});
