import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AudioInput,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  TranscriptItem,
} from '@arbio-station/voice-contracts';
import {
  GRADIUM_OUTPUT_PCM_FORMAT,
  WS_CLOSED,
  WS_OPEN,
  base64ToPcm,
  connectTranscription,
  connectTranslation,
  pcmToBase64,
  type WebSocketLike,
} from '../index.js';
import { MAX_WS_BUFFERED_BYTES } from '../ws-transport.js';

const DUMMY_GRADIUM_KEY = 'gd_test_dummy_transport_key_123456';

function makeGradiumOnlyConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    liveModel: '',
    supervisorModel: '',
    translationModel: 'gradium-s2s',
    gradiumApiKey: DUMMY_GRADIUM_KEY,
    gradiumUrl: 'https://api.gradium.ai',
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

function makeFrame24k80ms(
  sequence: number,
  overrides: Partial<AudioInput> = {}
): AudioInput {
  return {
    pcm: makePcm16(1920, sequence), // 1920 samples @ 24kHz = 80ms = 3840 bytes
    sampleRate: 24000,
    sequence,
    modeEpoch: 4,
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

  return {
    transcripts,
    audios,
    healths,
    errors,
    callbacks: {
      onTranscript: (item) => transcripts.push(item),
      onAudio: (audio) => audios.push(audio),
      onHealth: (health) => healths.push(health),
      onError: (error) => errors.push(error),
    },
  };
}

class FakeGradiumWebSocket extends EventEmitter implements WebSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  onSendHook?: (payload: Record<string, unknown>) => void;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly sent: Array<Record<string, unknown>> = [];

  constructor(url: string, headers: Record<string, string>) {
    super();
    this.url = url;
    this.headers = headers;
  }

  send(data: string): void {
    if (this.readyState !== WS_OPEN) {
      throw new Error('WebSocket is not open');
    }
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(parsed);
    this.onSendHook?.(parsed);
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

describe('Gradium S2S & STT transport backpressure recovery, timer lifecycle, and S2S interrupt timeline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['silence', 'VAD flush'] as const)(
    'keeps multiword alignment chunks in one guest turn until %s',
    async (boundary) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const rec = createCallbackRecorder();
      let ws!: FakeGradiumWebSocket;
      const stt = await connectTranscription(
        makeGradiumOnlyConfig(),
        { language: 'en', role: 'guest', participantId: 'p-guest-1', modeEpoch: 4 },
        rec.callbacks,
        {
          createWebSocket: (url, headers) => {
            ws = new FakeGradiumWebSocket(url, headers);
            queueMicrotask(() => ws.serverOpen());
            return ws;
          },
        }
      );
      ws.serverSend({ type: 'ready' });
      ws.serverSend({ type: 'text', text: 'the heating in', start_s: 0.1 });
      ws.serverSend({ type: 'end_text', stop_s: 0.8 });
      expect(rec.transcripts.filter((item) => item.final)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(700);
      ws.serverSend({
        type: 'text', text: "my apartment is not working and it's freezing", start_s: 0.9,
      });
      // New text cancels the earlier alignment's timer, even before its own end_text.
      await vi.advanceTimersByTimeAsync(500);
      expect(rec.transcripts.filter((item) => item.final)).toHaveLength(0);
      ws.serverSend({ type: 'end_text', stop_s: 3.5 });
      await vi.advanceTimersByTimeAsync(1_099);
      expect(rec.transcripts.filter((item) => item.final)).toHaveLength(0);

      if (boundary === 'silence') {
        await vi.advanceTimersByTimeAsync(1);
      } else {
        // 4 steps (320ms) is a natural breathing pause and MUST NOT chop the sentence!
        for (let i = 0; i < 9; i++) {
          ws.serverSend({ type: 'step', vad: [{ inactivity_prob: 0.9 }] });
        }
        expect(ws.sent.find((message) => message.type === 'flush')).toBeUndefined();
        // 10th step (800ms) triggers the VAD inactivity flush.
        ws.serverSend({ type: 'step', vad: [{ inactivity_prob: 0.9 }] });
        const flush = ws.sent.find((message) => message.type === 'flush');
        expect(flush).toMatchObject({ type: 'flush', flush_id: 1 });
        ws.serverSend({ type: 'flushed', flush_id: flush!.flush_id });
      }
      expect(rec.transcripts.filter((item) => item.final)).toEqual([
        expect.objectContaining({
          text: "the heating in my apartment is not working and it's freezing",
          startMs: 100, endMs: 3_500, final: true,
        }),
      ]);
      await vi.advanceTimersByTimeAsync(1_100);
      const closing = stt.close();
      ws.serverSend({ type: 'end_of_stream' });
      await closing;
      expect(rec.transcripts.filter((item) => item.final)).toHaveLength(1);
    }
  );

  it('finalizes punctuated sentences immediately at end_text without waiting for silence and clears pendingSegmentFlushId on empty flushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const rec = createCallbackRecorder();
    let ws!: FakeGradiumWebSocket;
    const stt = await connectTranscription(
      makeGradiumOnlyConfig(),
      { language: 'it', role: 'guest', participantId: 'p-guest-it', modeEpoch: 4 },
      rec.callbacks,
      {
        createWebSocket: (url, headers) => {
          ws = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );
    expect(ws.sent[0]).toMatchObject({
      type: 'setup',
      json_config: { language: 'it' },
    });
    ws.serverSend({ type: 'ready' });
    ws.serverSend({ type: 'text', text: 'Il riscaldamento non funziona', start_s: 0.1 });
    for (let i = 0; i < 10; i++) {
      ws.serverSend({ type: 'step', vad: [{ inactivity_prob: 0.9 }] });
    }
    expect(ws.sent.filter((m) => m.type === 'flush')).toHaveLength(1);
    // Punctuated completion arrives before `flushed`, clearing segmentText; `flushed` then arrives with empty segmentText.
    ws.serverSend({ type: 'text', text: '.', start_s: 1.4 });
    ws.serverSend({ type: 'end_text', stop_s: 1.5 });
    ws.serverSend({ type: 'flushed', flush_id: 1 });

    // Subsequent utterance MUST still be able to issue a second VAD flush (not wedged on pendingSegmentFlushId)!
    ws.serverSend({ type: 'text', text: 'serve assistenza', start_s: 2.0 });
    for (let i = 0; i < 10; i++) {
      ws.serverSend({ type: 'step', vad: [{ inactivity_prob: 0.9 }] });
    }
    expect(ws.sent.filter((m) => m.type === 'flush')).toHaveLength(2);
    ws.serverSend({ type: 'flushed', flush_id: 2 });

    expect(rec.transcripts.filter((item) => item.final)).toEqual([
      expect.objectContaining({ text: 'Il riscaldamento non funziona.', language: 'it', endMs: 1_500 }),
      expect.objectContaining({ text: 'serve assistenza', language: 'it' }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    const closing = stt.close();
    ws.serverSend({ type: 'end_of_stream' });
    await closing;
  });

  it('drains queued S2S translation audio during speaker silence once socket congestion clears without duplicate timers', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const rec = createCallbackRecorder();
    let ws!: FakeGradiumWebSocket;

    const tx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'de',
        targetLanguage: 'en',
        sourceRole: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      rec.callbacks,
      {
        queueDrainIntervalMs: 50,
        createWebSocket: (url, headers) => {
          ws = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );

    ws.serverSend({ type: 'ready', sample_rate: 24000 });

    // Congest socket before speaker sends a 3-frame utterance tail, then goes silent
    ws.bufferedAmount = MAX_WS_BUFFERED_BYTES + 128_000;
    const f1 = makeFrame24k80ms(1);
    const f2 = makeFrame24k80ms(2);
    const f3 = makeFrame24k80ms(3);

    tx.sendAudio(f1);
    tx.sendAudio(f2);
    tx.sendAudio(f3);

    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(0);
    // Single-flight retry timer despite multiple sendAudio calls while congested
    expect(vi.getTimerCount()).toBe(1);

    // Still congested on first retry tick -> nothing sent, single retry rescheduled
    await vi.advanceTimersByTimeAsync(50);
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);

    // Partial congestion relief: socket accepts 1 chunk before crossing MAX_WS_BUFFERED_BYTES again
    ws.bufferedAmount = 0;
    ws.onSendHook = (msg) => {
      if (msg.type === 'audio') {
        ws.bufferedAmount = MAX_WS_BUFFERED_BYTES + 10_000;
      }
    };

    await vi.advanceTimersByTimeAsync(50);
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    // Full congestion relief during continued speaker silence -> remaining 2 chunks drain in FIFO order
    ws.onSendHook = undefined;
    ws.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);

    const sentAudio = ws.sent.filter((m) => m.type === 'audio');
    expect(sentAudio).toHaveLength(3);
    expect(Array.from(base64ToPcm(String(sentAudio[0]?.audio)))).toEqual(Array.from(f1.pcm));
    expect(Array.from(base64ToPcm(String(sentAudio[1]?.audio)))).toEqual(Array.from(f2.pcm));
    expect(Array.from(base64ToPcm(String(sentAudio[2]?.audio)))).toEqual(Array.from(f3.pcm));

    // Queue empty -> retry timer stops automatically even before close()
    expect(vi.getTimerCount()).toBe(0);

    const closing = tx.close();
    ws.serverSend({ type: 'end_of_stream' });
    await closing;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drains queued STT audio during speaker silence and self-terminates with honest max_age overflow if congestion persists', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const rec = createCallbackRecorder();
    let socket!: FakeGradiumWebSocket;

    const stt = await connectTranscription(
      makeGradiumOnlyConfig(),
      {
        language: 'en',
        role: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      rec.callbacks,
      {
        queueDrainIntervalMs: 50,
        createWebSocket: (url, headers) => {
          socket = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => socket.serverOpen());
          return socket;
        },
      }
    );

    socket.serverSend({ type: 'ready', sample_rate: 24000 });

    // 1. Utterance tail queued under congestion then speaker pauses
    socket.bufferedAmount = MAX_WS_BUFFERED_BYTES + 64_000;
    stt.sendAudio(makeFrame24k80ms(1));
    stt.sendAudio(makeFrame24k80ms(2));
    expect(socket.sent.filter((m) => m.type === 'audio')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);

    // Congestion clears during silence -> queued audio drains without new sendAudio
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);
    expect(socket.sent.filter((m) => m.type === 'audio')).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);

    // Fallback STT segment timestamps (when server omits start_s/stop_s) match socket-written 160ms
    socket.serverSend({ type: 'text', text: 'Warm water' });
    socket.serverSend({ type: 'end_text' });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Warm water',
      startMs: 160,
      endMs: 160,
      final: true,
    });

    // 2. Sustained congestion past MAX_STT_QUEUE_AGE_MS (5,000ms) evicts honestly and stops timer
    socket.bufferedAmount = MAX_WS_BUFFERED_BYTES + 200_000;
    stt.sendAudio(makeFrame24k80ms(3));
    stt.sendAudio(makeFrame24k80ms(4));
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_200);
    expect(rec.errors.some((e) => e.code === 'STT_QUEUE_OVERFLOW' && e.message.includes('max_age'))).toBe(
      true
    );
    expect(rec.healths.some((h) => h.state === 'degraded')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // Clearing congestion later must not send aged-out stale audio
    socket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect(socket.sent.filter((m) => m.type === 'audio')).toHaveLength(2);

    const closing = stt.close();
    socket.serverSend({ type: 'end_of_stream' });
    await closing;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up all retry and EOS timers deterministically on interrupt(), close(), and unexpected disconnect', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });

    // A. Translation interrupt() + close() leave zero active timers and never leak cleared chunks
    const txRec = createCallbackRecorder();
    let txWs!: FakeGradiumWebSocket;
    const tx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'en',
        targetLanguage: 'fr',
        sourceRole: 'human',
        participantId: 'p-human-1',
        modeEpoch: 4,
      },
      txRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        closeDrainTimeoutMs: 250,
        createWebSocket: (url, headers) => {
          txWs = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => txWs.serverOpen());
          return txWs;
        },
      }
    );
    txWs.serverSend({ type: 'ready', sample_rate: 24000 });
    txWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 50_000;
    tx.sendAudio(makeFrame24k80ms(1, { role: 'human', participantId: 'p-human-1' }));
    expect(vi.getTimerCount()).toBe(1);

    tx.interrupt();
    expect(vi.getTimerCount()).toBe(0);

    // Even if congestion clears after interrupt, cleared pre-interrupt audio is never sent
    txWs.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);
    expect(txWs.sent.filter((m) => m.type === 'audio')).toHaveLength(0);

    // Queue again under congestion, then close() -> both retry timer and EOS timeout must clear
    txWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 50_000;
    tx.sendAudio(makeFrame24k80ms(2, { role: 'human', participantId: 'p-human-1' }));
    expect(vi.getTimerCount()).toBe(1);

    const txClosing = tx.close();
    txWs.serverSend({ type: 'end_of_stream' });
    await txClosing;
    expect(vi.getTimerCount()).toBe(0);

    // B. Unexpected remote disconnect on congested S2S and STT clears retry timers immediately
    const dropTxRec = createCallbackRecorder();
    let dropTxWs!: FakeGradiumWebSocket;
    const dropTx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'fr',
        targetLanguage: 'en',
        sourceRole: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      dropTxRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          dropTxWs = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => dropTxWs.serverOpen());
          return dropTxWs;
        },
      }
    );
    dropTxWs.serverSend({ type: 'ready', sample_rate: 24000 });
    dropTxWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 50_000;
    dropTx.sendAudio(makeFrame24k80ms(1));
    expect(vi.getTimerCount()).toBe(1);

    dropTxWs.close(1006, 'remote transport drop');
    expect(dropTxRec.errors.some((e) => e.code === 'TRANSLATION_DISCONNECTED')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await dropTx.close();

    const dropSttRec = createCallbackRecorder();
    let dropSttWs!: FakeGradiumWebSocket;
    const dropStt = await connectTranscription(
      makeGradiumOnlyConfig(),
      {
        language: 'fr',
        role: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      dropSttRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          dropSttWs = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => dropSttWs.serverOpen());
          return dropSttWs;
        },
      }
    );
    dropSttWs.serverSend({ type: 'ready', sample_rate: 24000 });
    dropSttWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 50_000;
    dropStt.sendAudio(makeFrame24k80ms(1));
    expect(vi.getTimerCount()).toBe(1);

    dropSttWs.close(1006, 'remote transport drop');
    expect(dropSttRec.errors.some((e) => e.code === 'STT_DISCONNECTED')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await dropStt.close();
  });

  it('computes S2S interrupt baseline solely from socket-written audio, ignoring evicted/cleared backlog while suppressing stale pre-interrupt output and passing fresh post-interrupt output', async () => {
    /**
     * DOCUMENTED TIMELINE ASSUMPTION & UNCERTAINTY:
     * Post-interrupt segment classification (`msgStartMs + 160ms < interruptedAtSentInputMs`)
     * assumes Gradium S2S `start_s` reports cumulative server-received input stream seconds
     * (consistent with Gradium ASR). Whether live Gradium S2S `start_s`/`stop_s` can instead
     * reflect output TTS positions or deliver new-segment audio prior to its first `text`
     * token is not offline-verifiable and requires live provider validation.
     */
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    const rec = createCallbackRecorder();
    let ws!: FakeGradiumWebSocket;

    const tx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'de',
        targetLanguage: 'en',
        sourceRole: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      rec.callbacks,
      {
        queueDrainIntervalMs: 50,
        createWebSocket: (url, headers) => {
          ws = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => ws.serverOpen());
          return ws;
        },
      }
    );

    // Preserve verified canonical S2S endpoint and PCM format pairing
    expect(ws.url).toBe('wss://api.gradium.ai/api/speech/s2s');
    expect(ws.sent[0]).toMatchObject({
      type: 'setup',
      model_name: 's2s-translate',
      stt_model_name: 'stt-translate',
      tts_model_name: 'default',
      input_format: 'pcm',
      output_format: GRADIUM_OUTPUT_PCM_FORMAT,
    });

    ws.serverSend({ type: 'ready', sample_rate: 24000 });

    // Phase 1: 8 direct frames (640ms) + 4 queued-then-drained frames (320ms) = 960ms written to socket
    for (let seq = 1; seq <= 8; seq++) {
      tx.sendAudio(makeFrame24k80ms(seq));
    }
    ws.bufferedAmount = MAX_WS_BUFFERED_BYTES + 100_000;
    for (let seq = 9; seq <= 12; seq++) {
      tx.sendAudio(makeFrame24k80ms(seq));
    }
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(8);

    ws.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(50);
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(12); // 12 * 80ms = 960ms server-received

    // Phase 2: Heavy congestion -> 110 accepted frames (8,800ms): 14 evicted (max_items), 96 queued unsent.
    // Client-accepted timeline is now 9,760ms, but server-received timeline is STILL 960ms.
    ws.bufferedAmount = MAX_WS_BUFFERED_BYTES + 200_000;
    for (let seq = 13; seq <= 122; seq++) {
      tx.sendAudio(makeFrame24k80ms(seq));
    }
    expect(rec.errors.some((e) => e.code === 'TRANSLATION_QUEUE_OVERFLOW')).toBe(true);
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(12);

    // Phase 3: Interrupt discards the 96 unsent queued chunks; baseline must be 960ms (NOT 9,760ms)
    tx.interrupt();
    expect(vi.getTimerCount()).toBe(0);

    // Phase 4: Stale delayed segment from pre-interrupt socket-written audio (start_s=0.35s => 350ms + 160ms < 960ms)
    // arrives when segmentOpen was false at interrupt(). Both its text and trailing audio must stay suppressed.
    ws.serverSend({ type: 'text', text: 'Stale pre-interrupt', start_s: 0.35 });
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 1)) });
    ws.serverSend({ type: 'text', text: 'trailing clause.', start_s: 0.65 });
    ws.serverSend({ type: 'end_text', stop_s: 0.9 });
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 2)) });

    expect(rec.audios).toHaveLength(0);
    expect(rec.transcripts).toHaveLength(0);

    // Phase 5: Congestion clears and speaker utters fresh post-interrupt speech (800ms written -> server at 1,760ms).
    // Server emits fresh segment at start_s=1.05s (1,050ms + 160ms >= 960ms). Under the old 9,760ms accepted-audio
    // baseline this would have been falsely silenced; with socket-written baseline it passes cleanly.
    ws.bufferedAmount = 0;
    for (let seq = 123; seq <= 132; seq++) {
      tx.sendAudio(makeFrame24k80ms(seq));
    }
    expect(ws.sent.filter((m) => m.type === 'audio')).toHaveLength(22);

    ws.serverSend({ type: 'text', text: 'Fresh post-interrupt utterance.', start_s: 1.05 });
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 3)) });
    ws.serverSend({ type: 'end_text', stop_s: 1.7 });

    expect(rec.audios).toHaveLength(1);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Fresh post-interrupt utterance.',
      startMs: 1050,
      endMs: 1700,
      delivery: 'generated',
      final: true,
    });

    // Phase 6: When server omits start_s on a post-interrupt segment, preserve existing lift behavior
    tx.interrupt();
    ws.serverSend({ type: 'text', text: 'Timestamp omitted segment.' });
    ws.serverSend({ type: 'audio', audio: pcmToBase64(makePcm16(320, 4)) });
    ws.serverSend({ type: 'end_text' });

    expect(rec.audios).toHaveLength(2);
    expect(rec.transcripts.at(-1)).toMatchObject({
      text: 'Timestamp omitted segment.',
      delivery: 'generated',
      final: true,
    });

    const closing = tx.close();
    ws.serverSend({ type: 'end_of_stream' });
    await closing;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts S2S translation queue, retry timer, socket, and future sendAudio on server {type:"error"} and open-socket error', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });

    // 1. Application-level { type: 'error' } while socket is WS_OPEN and audio is queued under congestion
    const appErrRec = createCallbackRecorder();
    let appErrWs!: FakeGradiumWebSocket;
    const appErrTx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'de',
        targetLanguage: 'en',
        sourceRole: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      appErrRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          appErrWs = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => appErrWs.serverOpen());
          return appErrWs;
        },
      }
    );

    appErrWs.serverSend({ type: 'ready', sample_rate: 24000 });
    appErrWs.serverSend({ type: 'text', text: 'Partial before stream error', start_s: 0.2 });
    appErrWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 80_000;
    appErrTx.sendAudio(makeFrame24k80ms(1));
    appErrTx.sendAudio(makeFrame24k80ms(2));
    expect(vi.getTimerCount()).toBe(1);
    const sentBeforeAppErr = appErrWs.sent.length;

    // Server sends application-level error WITHOUT closing the socket first
    expect(appErrWs.readyState).toBe(WS_OPEN);
    appErrWs.serverSend({
      type: 'error',
      code: 4029,
      message: `Quota error for ${DUMMY_GRADIUM_KEY}`,
    });

    // Retry timer cleared, socket closed/detached, partial finalized as 'interrupted', key scrubbed
    expect(vi.getTimerCount()).toBe(0);
    expect(appErrWs.readyState).toBe(WS_CLOSED);
    expect(appErrRec.healths.at(-1)?.state).toBe('failed');
    expect(appErrRec.errors).toHaveLength(1);
    expect(appErrRec.errors[0]?.code).toBe('TRANSLATION_S2S_ERROR');
    expect(appErrRec.errors[0]?.message).not.toContain(DUMMY_GRADIUM_KEY);
    expect(appErrRec.transcripts.at(-1)).toMatchObject({
      text: 'Partial before stream error',
      delivery: 'interrupted',
      final: true,
    });

    // Clear congestion, advance timers, and attempt post-error valid + invalid sendAudio -> zero writes/timers/accepts
    appErrWs.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(300);
    appErrTx.sendAudio(makeFrame24k80ms(3));
    appErrTx.sendAudio(makeFrame24k80ms(4, { pcm: new Uint8Array(0) })); // invalid PCM ignored once closed
    appErrTx.interrupt();
    expect(appErrWs.sent).toHaveLength(sentBeforeAppErr);
    expect(vi.getTimerCount()).toBe(0);
    expect(appErrRec.errors).toHaveLength(1);

    // Subsequent close() is idempotent and preserves 'failed' health
    await appErrTx.close();
    await appErrTx.close();
    expect(appErrRec.healths.at(-1)?.state).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);

    // 2. Socket 'error' event emitted while readyState is still WS_OPEN with queued audio
    const sockErrRec = createCallbackRecorder();
    let sockErrWs!: FakeGradiumWebSocket;
    const sockErrTx = await connectTranslation(
      makeGradiumOnlyConfig(),
      {
        sourceLanguage: 'fr',
        targetLanguage: 'de',
        sourceRole: 'human',
        participantId: 'p-human-1',
        modeEpoch: 4,
      },
      sockErrRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          sockErrWs = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => sockErrWs.serverOpen());
          return sockErrWs;
        },
      }
    );

    sockErrWs.serverSend({ type: 'ready', sample_rate: 24000 });
    sockErrWs.bufferedAmount = MAX_WS_BUFFERED_BYTES + 80_000;
    sockErrTx.sendAudio(makeFrame24k80ms(1, { role: 'human', participantId: 'p-human-1' }));
    expect(vi.getTimerCount()).toBe(1);
    const sentBeforeSockErr = sockErrWs.sent.length;

    expect(sockErrWs.readyState).toBe(WS_OPEN);
    sockErrWs.serverError(new Error('TLS frame decode error while socket still open'));

    expect(vi.getTimerCount()).toBe(0);
    expect(sockErrWs.readyState).toBe(WS_CLOSED);
    expect(sockErrRec.healths.at(-1)?.state).toBe('failed');
    expect(sockErrRec.errors).toEqual([
      expect.objectContaining({ code: 'TRANSLATION_SOCKET_ERROR' }),
    ]);

    sockErrWs.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(300);
    sockErrTx.sendAudio(makeFrame24k80ms(2, { role: 'human', participantId: 'p-human-1' }));
    sockErrTx.sendAudio(
      makeFrame24k80ms(3, { role: 'human', participantId: 'p-human-1', pcm: new Uint8Array(0) })
    );
    expect(sockErrWs.sent).toHaveLength(sentBeforeSockErr);
    expect(vi.getTimerCount()).toBe(0);
    expect(sockErrRec.errors).toHaveLength(1);

    await sockErrTx.close();
    expect(sockErrRec.healths.at(-1)?.state).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts STT transcription queue, retry timer, socket, and future sendAudio on server {type:"error"} and open-socket error', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });

    // 1. Application-level { type: 'error' } while STT socket is WS_OPEN with queued audio
    const appErrRec = createCallbackRecorder();
    let appErrSocket!: FakeGradiumWebSocket;
    const appErrStt = await connectTranscription(
      makeGradiumOnlyConfig(),
      {
        language: 'en',
        role: 'guest',
        participantId: 'p-guest-1',
        modeEpoch: 4,
      },
      appErrRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          appErrSocket = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => appErrSocket.serverOpen());
          return appErrSocket;
        },
      }
    );

    appErrSocket.serverSend({ type: 'ready', sample_rate: 24000 });
    appErrSocket.serverSend({ type: 'text', text: 'Open utterance', start_s: 0.1 });
    appErrSocket.bufferedAmount = MAX_WS_BUFFERED_BYTES + 80_000;
    appErrStt.sendAudio(makeFrame24k80ms(1));
    appErrStt.sendAudio(makeFrame24k80ms(2));
    expect(vi.getTimerCount()).toBe(1);
    const sentBeforeAppErr = appErrSocket.sent.length;

    expect(appErrSocket.readyState).toBe(WS_OPEN);
    appErrSocket.serverSend({
      type: 'error',
      code: 1011,
      message: `Upstream ASR error (${DUMMY_GRADIUM_KEY})`,
    });

    expect(vi.getTimerCount()).toBe(0);
    expect(appErrSocket.readyState).toBe(WS_CLOSED);
    expect(appErrRec.healths.at(-1)?.state).toBe('failed');
    expect(appErrRec.errors).toHaveLength(1);
    expect(appErrRec.errors[0]?.code).toBe('STT_STREAM_ERROR');
    expect(appErrRec.errors[0]?.message).not.toContain(DUMMY_GRADIUM_KEY);
    expect(appErrRec.transcripts.at(-1)).toMatchObject({
      text: 'Open utterance',
      final: true,
    });

    appErrSocket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(300);
    appErrStt.sendAudio(makeFrame24k80ms(3));
    appErrStt.sendAudio(makeFrame24k80ms(4, { pcm: new Uint8Array(0) }));
    expect(appErrSocket.sent).toHaveLength(sentBeforeAppErr);
    expect(vi.getTimerCount()).toBe(0);
    expect(appErrRec.errors).toHaveLength(1);

    await appErrStt.close();
    await appErrStt.close();
    expect(appErrRec.healths.at(-1)?.state).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);

    // 2. Socket 'error' event emitted while STT socket readyState is still WS_OPEN with queued audio
    const sockErrRec = createCallbackRecorder();
    let sockErrSocket!: FakeGradiumWebSocket;
    const sockErrStt = await connectTranscription(
      makeGradiumOnlyConfig(),
      {
        language: 'de',
        role: 'human',
        participantId: 'p-human-1',
        modeEpoch: 4,
      },
      sockErrRec.callbacks,
      {
        queueDrainIntervalMs: 40,
        createWebSocket: (url, headers) => {
          sockErrSocket = new FakeGradiumWebSocket(url, headers);
          queueMicrotask(() => sockErrSocket.serverOpen());
          return sockErrSocket;
        },
      }
    );

    sockErrSocket.serverSend({ type: 'ready', sample_rate: 24000 });
    sockErrSocket.bufferedAmount = MAX_WS_BUFFERED_BYTES + 80_000;
    sockErrStt.sendAudio(makeFrame24k80ms(1, { role: 'human', participantId: 'p-human-1' }));
    expect(vi.getTimerCount()).toBe(1);
    const sentBeforeSockErr = sockErrSocket.sent.length;

    expect(sockErrSocket.readyState).toBe(WS_OPEN);
    sockErrSocket.serverError(new Error('Socket write reset while still open'));

    expect(vi.getTimerCount()).toBe(0);
    expect(sockErrSocket.readyState).toBe(WS_CLOSED);
    expect(sockErrRec.healths.at(-1)?.state).toBe('failed');
    expect(sockErrRec.errors).toEqual([
      expect.objectContaining({ code: 'STT_SOCKET_ERROR' }),
    ]);

    sockErrSocket.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(300);
    sockErrStt.sendAudio(makeFrame24k80ms(2, { role: 'human', participantId: 'p-human-1' }));
    sockErrStt.sendAudio(
      makeFrame24k80ms(3, { role: 'human', participantId: 'p-human-1', pcm: new Uint8Array(0) })
    );
    expect(sockErrSocket.sent).toHaveLength(sentBeforeSockErr);
    expect(vi.getTimerCount()).toBe(0);
    expect(sockErrRec.errors).toHaveLength(1);

    await sockErrStt.close();
    expect(sockErrRec.healths.at(-1)?.state).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);
  });
});
