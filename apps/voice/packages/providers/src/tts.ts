import type { Language, ProviderConfig, ProviderHealth } from '@arbio-station/voice-contracts';
import {
  BoundedQueue,
  GRADIUM_OUTPUT_PCM_FORMAT,
  GRADIUM_OUTPUT_SAMPLE_RATE,
  base64ToPcm,
  normalizeOutputSampleRate,
} from './audio.js';
import {
  ProviderError,
  nonEmpty,
  resolveGradiumEndpoints,
  sanitizeErrorMessage,
  toSafeErrorPayload,
} from './sanitize.js';
import { GRADIUM_TARGET_VOICES } from './translation.js';
import {
  MAX_WS_BUFFERED_BYTES,
  WS_OPEN,
  decodeWsMessageData,
  defaultWebSocketFactory,
  type WebSocketFactory,
  type WebSocketLike,
} from './ws-transport.js';

/**
 * ===============================================================================================
 * Real-Time Streaming Gradium Text-to-Speech Adapter (`wss://api.gradium.ai/api/speech/tts`)
 * ===============================================================================================
 *
 * Powers Stage 3 of Arbio Station's feature-flagged Gradium cascaded voice concierge pipeline:
 *   Gradium Streaming ASR -> Gemini Flash Streaming LLM -> SentenceChunker -> Gradium Streaming TTS
 *
 * Protocol & Performance Guarantees:
 * - Native 24 kHz PCM16 output (`output_format: 'pcm_24000'`), matching BOTH browser playback and
 *   Vonage Video Audio Connector's native 24 kHz binary WebSocket rate (zero resampling loss).
 * - True incremental streaming: `SentenceChunker` pushes clauses/sentences directly down the live
 *   TTS WebSocket while Gemini Flash is still streaming tokens, achieving minimal Time-to-First-Audio.
 * - Bounded memory & socket backpressure: `BoundedQueue` caps pending text items, bytes, and age;
 *   a single-flight retry timer drains queued text once socket congestion clears.
 * - Instant synchronous barge-in (`cancel()`): halts audio callbacks, clears all queues and timers,
 *   and detaches/closes the socket immediately so zero stale audio frames leak after interruption.
 * - Defense-in-depth hygiene: SSRF-safe TLS endpoint validation (`resolveGradiumEndpoints`), strict
 *   voice ID regex validation, bounded chunk sizing, and `sanitizeErrorMessage()` scrubbing on every
 *   error path so `GRADIUM_API_KEY` never appears in logs, diagnostics, or client frames.
 */

const CONNECT_TIMEOUT_MS = 10_000;
const READY_TIMEOUT_MS = 8_000;
const EOS_DRAIN_TIMEOUT_MS = 4_000;
const IDLE_AUDIO_TIMEOUT_MS = 15_000;
const QUEUE_DRAIN_RETRY_MS = 50;

const MAX_TTS_QUEUE_ITEMS = 64;
const MAX_TTS_QUEUE_BYTES = 64_000;
const MAX_TTS_QUEUE_AGE_MS = 12_000;
const MAX_SINGLE_TEXT_CHUNK_CHARS = 2_000;
const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Common multilingual abbreviations where a trailing period must NOT prematurely split speech. */
const ABBREVIATION_SUFFIX =
  /(?:^|[\s(])(?:dr|mr|mrs|ms|prof|st|str|nr|ca|etc|vs|approx|tel|min|max|hr|hrs|eg|ie|e\.g|i\.e|z\.b|u\.a|d\.h|bzw|mme|mlle|sig|dott)\.$/i;

export interface SentenceChunkerOptions {
  /** Minimum characters before flushing on a soft clause punctuation mark (first chunk uses lower threshold for fast TTFA). */
  firstClauseMinChars?: number;
  subsequentClauseMinChars?: number;
  /** Hard ceiling before forcing a word-boundary split on long unpunctuated output. */
  maxChunkChars?: number;
}

/**
 * Strips markdown tokens, inline code fences, and raw URLs so Gradium TTS reads clean,
 * conversational speech rather than pronouncing asterisks or URLs character by character.
 */
export function sanitizeForSpokenTts(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*[-*•]\s+/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, '$1')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ' ');
}

/**
 * Incremental streaming text chunker that converts LLM token deltas into natural,
 * synthesis-ready clauses and sentences for Gradium's real-time TTS WebSocket.
 *
 * Optimizes Time-To-First-Audio (TTFA) by flushing the opening clause early once a natural
 * pause punctuation mark appears, while protecting decimal numbers (`21.5`), clock times
 * (`15:00`), and multilingual abbreviations (`Dr.`, `z.B.`, `e.g.`) from unnatural breaks.
 */
export class SentenceChunker {
  private buffer = '';
  private emittedChunks = 0;
  private readonly firstClauseMinChars: number;
  private readonly subsequentClauseMinChars: number;
  private readonly maxChunkChars: number;

  constructor(options: SentenceChunkerOptions = {}) {
    this.firstClauseMinChars = Math.max(12, options.firstClauseMinChars ?? 28);
    this.subsequentClauseMinChars = Math.max(20, options.subsequentClauseMinChars ?? 48);
    this.maxChunkChars = Math.max(60, options.maxChunkChars ?? 180);
  }

  push(delta: string): string[] {
    if (!delta) return [];
    const cleaned = sanitizeForSpokenTts(delta);
    if (!cleaned) return [];

    // Collapse duplicate spaces across delta boundaries without stripping single inter-token spaces
    const joined = this.buffer + cleaned;
    this.buffer = joined.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ');

    const ready: string[] = [];
    while (true) {
      const cut = this.findNextBoundary(this.buffer);
      if (cut === null) break;
      const piece = this.buffer.slice(0, cut).trim();
      this.buffer = this.buffer.slice(cut).trimStart();
      if (piece.length > 0) {
        ready.push(piece);
        this.emittedChunks += 1;
      }
    }
    return ready;
  }

  flush(): string[] {
    const remaining = this.buffer.trim();
    this.buffer = '';
    if (!remaining) return [];
    this.emittedChunks += 1;
    return [remaining];
  }

  reset(): void {
    this.buffer = '';
    this.emittedChunks = 0;
  }

  private findNextBoundary(text: string): number | null {
    const clauseMin =
      this.emittedChunks === 0 ? this.firstClauseMinChars : this.subsequentClauseMinChars;

    // 1. Prefer true sentence terminators followed by whitespace (guards decimals like 21.5 and URLs)
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
      const next = text[i + 1];
      if (next !== undefined && !/\s/.test(next)) {
        // Decimal number (21.5), ellipsis continuation (...), or domain token
        continue;
      }
      if (next === undefined) {
        // Wait for the following character on '.' in case it's a decimal or ellipsis,
        // unless it's '!' / '?' / '…' which are unambiguous sentence ends.
        if (ch === '.') continue;
      }
      const candidate = text.slice(0, i + 1).trim();
      if (candidate.length < 2) continue;
      if (ch === '.' && ABBREVIATION_SUFFIX.test(candidate)) continue;
      return i + 1;
    }

    // 2. Soft clause break (comma / semicolon / colon / em-dash) for fast TTFA once threshold met
    if (text.length >= clauseMin) {
      for (let i = clauseMin - 1; i < text.length; i += 1) {
        const ch = text[i];
        if (ch !== ',' && ch !== ';' && ch !== ':' && ch !== '—' && ch !== '–') continue;
        const next = text[i + 1];
        if (next === undefined || !/\s/.test(next)) continue; // Avoid splitting 15:00 or 1,000
        return i + 1;
      }
    }

    // 3. Hard ceiling: split cleanly at the last whitespace before maxChunkChars
    if (text.length >= this.maxChunkChars) {
      const spaceIdx = text.lastIndexOf(' ', this.maxChunkChars);
      if (spaceIdx >= 20) return spaceIdx;
      return this.maxChunkChars;
    }

    return null;
  }
}

export interface GradiumTtsOptions {
  language: Language;
  modeEpoch: number;
  voiceId?: string;
  recipient?: 'guest' | 'human';
  source?: 'arbio-station' | 'translation';
}

export interface GradiumTtsCallbacks {
  onAudio: (chunk: {
    pcm: Uint8Array;
    sampleRate: 16000 | 24000 | 48000;
    modeEpoch: number;
    recipient: 'guest' | 'human';
    source: 'arbio-station' | 'translation';
  }) => void;
  onFirstAudio?: (ttfaMs: number) => void;
  onWordTimestamp?: (entry: { text: string; startMs?: number; stopMs?: number }) => void;
  onHealth?: (health: ProviderHealth) => void;
  onError: (error: { code: string; message: string }) => void;
  onComplete?: () => void;
}

export interface GradiumTtsDeps {
  createWebSocket?: WebSocketFactory;
  connectTimeoutMs?: number;
  readyTimeoutMs?: number;
  eosDrainTimeoutMs?: number;
  idleAudioTimeoutMs?: number;
  queueDrainIntervalMs?: number;
  voiceId?: string;
  now?: () => number;
}

export interface GradiumTtsStream {
  readonly voiceId: string;
  readonly sampleRate: number;
  sendText(text: string): boolean;
  finish(): Promise<void>;
  cancel(): void;
}

interface GradiumTtsWireMessage {
  type?: string;
  audio?: string;
  text?: string;
  start_s?: number;
  stop_s?: number;
  sample_rate?: number;
  request_id?: string;
  message?: string;
  code?: number | string;
}

/** Resolves a validated Gradium catalog or override voice ID for the target language. */
export function resolveGradiumTtsVoiceId(
  config: ProviderConfig,
  language: Language,
  explicitOverride?: string
): string {
  const candidate = explicitOverride ?? config.gradiumVoiceId;
  if (candidate !== undefined && candidate.trim().length > 0) {
    const trimmed = candidate.trim();
    if (!VOICE_ID_PATTERN.test(trimmed)) {
      throw new ProviderError(
        'TTS_INVALID_OPTIONS',
        'Configured Gradium TTS voice_id has an invalid format'
      );
    }
    return trimmed;
  }
  return GRADIUM_TARGET_VOICES[language] ?? GRADIUM_TARGET_VOICES.en;
}

function detachAndCloseTtsSocket(sock: WebSocketLike | null): void {
  if (!sock) return;
  sock.removeAllListeners?.();
  sock.on('error', () => {
    // Prevent unhandled error events during async TCP close
  });
  try {
    if (sock.readyState === WS_OPEN) {
      sock.close(1000);
    } else {
      sock.terminate?.();
      sock.close();
    }
  } catch {
    // Ignore teardown errors
  }
}

/**
 * Opens a real-time bidirectional Gradium TTS WebSocket stream (`wss://api.gradium.ai/api/speech/tts`).
 * Callers stream incremental sentences via `sendText(...)` and finalize with `finish()`, or
 * synchronously abort playback on barge-in with `cancel()`.
 */
export async function connectGradiumTts(
  config: ProviderConfig,
  options: GradiumTtsOptions,
  callbacks: GradiumTtsCallbacks,
  deps?: GradiumTtsDeps
): Promise<GradiumTtsStream> {
  const healthId = 'gradium-tts';
  const healthLabel = 'Gradium Streaming TTS';
  const recipient = options.recipient ?? 'guest';
  const source = options.source ?? 'arbio-station';

  const emitHealth = (
    state: ProviderHealth['state'],
    configured: boolean,
    detail?: string
  ): void => {
    callbacks.onHealth?.({
      id: healthId,
      label: healthLabel,
      configured,
      state,
      detail,
    });
  };

  if (!nonEmpty(config.gradiumApiKey)) {
    const detail = 'Missing gradiumApiKey for Gradium Streaming TTS';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError('TTS_UNCONFIGURED', `Gradium TTS is not configured: ${detail}`);
  }

  let ttsWsUrl: string;
  try {
    ttsWsUrl = resolveGradiumEndpoints(config.gradiumUrl).ttsWsUrl;
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err, config, 'Invalid Gradium TTS endpoint');
    emitHealth('failed', false, safeMsg);
    throw err instanceof ProviderError
      ? err
      : new ProviderError('INVALID_PROVIDER_URL', safeMsg);
  }

  const voiceId = resolveGradiumTtsVoiceId(
    config,
    options.language,
    options.voiceId ?? deps?.voiceId
  );
  const apiKey = config.gradiumApiKey.trim();
  const createWs = deps?.createWebSocket ?? defaultWebSocketFactory;
  const connectTimeoutMs = deps?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const readyTimeoutMs = deps?.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const eosDrainTimeoutMs = deps?.eosDrainTimeoutMs ?? EOS_DRAIN_TIMEOUT_MS;
  const idleAudioTimeoutMs = deps?.idleAudioTimeoutMs ?? IDLE_AUDIO_TIMEOUT_MS;
  const queueDrainIntervalMs = Math.max(10, deps?.queueDrainIntervalMs ?? QUEUE_DRAIN_RETRY_MS);
  const clockNow = deps?.now ?? (() => Date.now());

  let ws: WebSocketLike | null = null;
  let serverReady = false;
  let finishing = false;
  let eosSent = false;
  let cancelled = false;
  let closed = false;
  let completeEmitted = false;
  let finishPromise: Promise<void> | null = null;
  let resolveReadyWaiter: (() => void) | null = null;
  let resolveEosWaiter: (() => void) | null = null;

  let outputSampleRate = GRADIUM_OUTPUT_SAMPLE_RATE;
  let firstTextSentAt: number | null = null;
  let firstAudioEmitted = false;
  let drainRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let drainingQueue = false;

  const clearDrainRetryTimer = (): void => {
    if (drainRetryTimer !== null) {
      clearTimeout(drainRetryTimer);
      drainRetryTimer = null;
    }
  };

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const textQueue = new BoundedQueue<string>({
    maxItems: MAX_TTS_QUEUE_ITEMS,
    maxBytes: MAX_TTS_QUEUE_BYTES,
    maxAgeMs: MAX_TTS_QUEUE_AGE_MS,
    now: clockNow,
    byteLengthOf: (chunk) => Buffer.byteLength(chunk, 'utf8'),
    onDrop: ({ reason, droppedCount }) => {
      if (closed || cancelled) return;
      const msg = `Gradium TTS text queue dropped ${droppedCount} chunk(s) (${reason})`;
      emitHealth('degraded', true, msg);
      callbacks.onError({ code: 'TTS_QUEUE_OVERFLOW', message: msg });
    },
  });

  const sendJson = (payload: Record<string, unknown>): boolean => {
    if (!ws || ws.readyState !== WS_OPEN || closed || cancelled) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      if (!closed && !cancelled) {
        const safe = toSafeErrorPayload(
          err,
          config,
          'TTS_SEND_FAILED',
          'Failed to write frame to Gradium TTS socket'
        );
        emitHealth('degraded', true, safe.message);
        callbacks.onError(safe);
      }
      return false;
    }
  };

  const armIdleTimer = (): void => {
    clearIdleTimer();
    if (closed || cancelled) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (closed || cancelled) return;
      abortFatal('TTS_STREAM_TIMEOUT', 'Gradium TTS stream stalled while synthesizing audio');
    }, idleAudioTimeoutMs);
    idleTimer.unref?.();
  };

  const sendTextFrame = (text: string): boolean => {
    const sent = sendJson({ type: 'text', text });
    if (sent) {
      if (firstTextSentAt === null) {
        firstTextSentAt = clockNow();
      }
      armIdleTimer();
    }
    return sent;
  };

  const maybeSendEndOfStream = (): void => {
    if (!finishing || eosSent || !serverReady || textQueue.size > 0 || closed || cancelled) {
      return;
    }
    if (sendJson({ type: 'end_of_stream' })) {
      eosSent = true;
    }
  };

  function scheduleDrainRetryIfNeeded(): void {
    if (
      closed ||
      cancelled ||
      !serverReady ||
      !ws ||
      ws.readyState !== WS_OPEN ||
      textQueue.size === 0
    ) {
      clearDrainRetryTimer();
      return;
    }
    if (drainRetryTimer !== null) return;
    drainRetryTimer = setTimeout(() => {
      drainRetryTimer = null;
      drainQueuedText();
    }, queueDrainIntervalMs);
    drainRetryTimer.unref?.();
  }

  function drainQueuedText(): void {
    if (drainingQueue) return;
    if (!serverReady || closed || cancelled || !ws || ws.readyState !== WS_OPEN) {
      if (closed || cancelled || !ws || ws.readyState !== WS_OPEN) {
        clearDrainRetryTimer();
      }
      return;
    }
    drainingQueue = true;
    try {
      while (textQueue.size > 0) {
        if ((ws.bufferedAmount ?? 0) > MAX_WS_BUFFERED_BYTES) {
          break;
        }
        const nextText = textQueue.shift();
        if (!nextText) break;
        if (!sendTextFrame(nextText)) break;
      }
      if (textQueue.size === 0) {
        maybeSendEndOfStream();
      }
    } finally {
      drainingQueue = false;
      scheduleDrainRetryIfNeeded();
    }
  }

  const settleWaiters = (): void => {
    const readyWaiter = resolveReadyWaiter;
    resolveReadyWaiter = null;
    readyWaiter?.();
    const eosWaiter = resolveEosWaiter;
    resolveEosWaiter = null;
    eosWaiter?.();
  };

  function abortFatal(code: string, message: string): void {
    clearDrainRetryTimer();
    clearIdleTimer();
    textQueue.clear();
    serverReady = false;

    const wasActive = !closed && !cancelled;
    closed = true;

    const failedWs = ws;
    ws = null;
    detachAndCloseTtsSocket(failedWs);
    settleWaiters();

    if (wasActive) {
      emitHealth('failed', true, message);
      callbacks.onError({ code, message });
    }
  }

  const handleServerMessage = (raw: Buffer | ArrayBuffer | Buffer[] | string): void => {
    if (closed || cancelled) return;

    let msg: GradiumTtsWireMessage;
    try {
      msg = JSON.parse(decodeWsMessageData(raw)) as GradiumTtsWireMessage;
    } catch {
      callbacks.onError({
        code: 'TTS_PROTOCOL_ERROR',
        message: 'Received malformed JSON message from Gradium TTS',
      });
      return;
    }

    switch (msg.type) {
      case 'ready': {
        serverReady = true;
        if (
          typeof msg.sample_rate === 'number' &&
          Number.isFinite(msg.sample_rate) &&
          msg.sample_rate >= 8_000
        ) {
          outputSampleRate = msg.sample_rate;
        }
        emitHealth('active', true, `Gradium TTS active (voice=${voiceId}, ${outputSampleRate}Hz)`);
        const readyWaiter = resolveReadyWaiter;
        resolveReadyWaiter = null;
        readyWaiter?.();
        drainQueuedText();
        maybeSendEndOfStream();
        break;
      }

      case 'audio': {
        if (!msg.audio || closed || cancelled) break;
        clearIdleTimer();
        try {
          const rawPcm = base64ToPcm(msg.audio);
          const normalized = normalizeOutputSampleRate(rawPcm, outputSampleRate);
          if (!firstAudioEmitted) {
            firstAudioEmitted = true;
            if (firstTextSentAt !== null) {
              callbacks.onFirstAudio?.(Math.max(0, clockNow() - firstTextSentAt));
            }
          }
          callbacks.onAudio({
            pcm: normalized.pcm,
            sampleRate: normalized.sampleRate,
            modeEpoch: options.modeEpoch,
            recipient,
            source,
          });
          if (!closed && !cancelled && !completeEmitted) {
            armIdleTimer();
          }
        } catch (err) {
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'TTS_AUDIO_DECODE_ERROR',
              'Invalid PCM audio chunk from Gradium TTS'
            )
          );
        }
        break;
      }

      case 'text': {
        if (typeof msg.text === 'string' && msg.text.length > 0 && callbacks.onWordTimestamp) {
          const startMs =
            typeof msg.start_s === 'number' && Number.isFinite(msg.start_s) && msg.start_s >= 0
              ? Math.round(msg.start_s * 1000)
              : undefined;
          const stopMs =
            typeof msg.stop_s === 'number' && Number.isFinite(msg.stop_s) && msg.stop_s >= 0
              ? Math.round(msg.stop_s * 1000)
              : undefined;
          callbacks.onWordTimestamp({
            text: msg.text,
            ...(startMs !== undefined ? { startMs } : {}),
            ...(stopMs !== undefined ? { stopMs } : {}),
          });
        }
        break;
      }

      case 'end_of_stream': {
        clearIdleTimer();
        clearDrainRetryTimer();
        if (!completeEmitted && !cancelled) {
          completeEmitted = true;
          callbacks.onComplete?.();
        }
        const eosWaiter = resolveEosWaiter;
        resolveEosWaiter = null;
        eosWaiter?.();
        break;
      }

      case 'error': {
        const safeMsg = sanitizeErrorMessage(
          msg.message || `Gradium TTS error (${String(msg.code ?? 'unknown')})`,
          config,
          'Gradium TTS stream error'
        );
        abortFatal('TTS_STREAM_ERROR', safeMsg);
        break;
      }

      default:
        break;
    }
  };

  emitHealth('connecting', true, `Connecting Gradium TTS (${options.language})`);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      closed = true;
      const failedWs = ws;
      ws = null;
      detachAndCloseTtsSocket(failedWs);
      const msg = 'Timed out connecting to Gradium TTS WebSocket';
      emitHealth('failed', true, msg);
      reject(new ProviderError('TTS_CONNECT_TIMEOUT', msg));
    }, connectTimeoutMs);
    timer.unref?.();

    try {
      ws = createWs(ttsWsUrl, { 'x-api-key': apiKey });
    } catch (err) {
      clearTimeout(timer);
      closed = true;
      const safeMsg = sanitizeErrorMessage(err, config, 'Failed to initialize Gradium TTS socket');
      emitHealth('failed', true, safeMsg);
      reject(new ProviderError('TTS_CONNECT_FAILED', safeMsg));
      return;
    }

    ws.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sendJson({
        type: 'setup',
        model_name: 'default',
        voice_id: voiceId,
        output_format: GRADIUM_OUTPUT_PCM_FORMAT,
        json_config: {
          rewrite_rules: options.language,
        },
      });
      resolve();
    });

    ws.on('message', handleServerMessage);

    ws.on('error', (err: Error) => {
      const safeMsg = sanitizeErrorMessage(err, config, 'Gradium TTS WebSocket error');
      if (!settled) {
        settled = true;
        closed = true;
        clearTimeout(timer);
        const failedWs = ws;
        ws = null;
        detachAndCloseTtsSocket(failedWs);
        emitHealth('failed', true, safeMsg);
        reject(new ProviderError('TTS_CONNECT_FAILED', safeMsg));
        return;
      }
      abortFatal('TTS_SOCKET_ERROR', safeMsg);
    });

    ws.on('close', (code: number, reason: Buffer | string) => {
      clearDrainRetryTimer();
      clearIdleTimer();
      const reasonText =
        typeof reason === 'string'
          ? reason
          : Buffer.isBuffer(reason)
            ? reason.toString('utf8')
            : '';
      const safeReason = sanitizeErrorMessage(
        reasonText || `Gradium TTS socket closed (${code})`,
        config,
        'Gradium TTS WebSocket closed'
      );

      if (!settled) {
        settled = true;
        closed = true;
        clearTimeout(timer);
        const failedWs = ws;
        ws = null;
        detachAndCloseTtsSocket(failedWs);
        emitHealth('failed', true, safeReason);
        reject(new ProviderError('TTS_CONNECT_CLOSED', safeReason));
        return;
      }

      if (!finishing && !cancelled && !closed) {
        abortFatal('TTS_DISCONNECTED', safeReason);
        return;
      }

      if (finishing && !cancelled && !completeEmitted) {
        completeEmitted = true;
        callbacks.onComplete?.();
      }
      closed = true;
      settleWaiters();
    });
  });

  return {
    get voiceId(): string {
      return voiceId;
    },
    get sampleRate(): number {
      return outputSampleRate;
    },

    sendText(rawText: string): boolean {
      if (closed || cancelled || finishing) return false;
      const cleaned = rawText.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
      if (!cleaned) return false;
      const bounded = cleaned.slice(0, MAX_SINGLE_TEXT_CHUNK_CHARS);

      if (
        serverReady &&
        textQueue.size === 0 &&
        ws &&
        ws.readyState === WS_OPEN &&
        (ws.bufferedAmount ?? 0) <= MAX_WS_BUFFERED_BYTES
      ) {
        return sendTextFrame(bounded);
      }

      const queued = textQueue.push(bounded);
      if (serverReady && textQueue.size > 0) {
        drainQueuedText();
      }
      return queued;
    },

    finish(): Promise<void> {
      if (finishPromise) return finishPromise;
      finishPromise = (async () => {
        if (closed || cancelled) return;
        finishing = true;

        // Wait briefly for `ready` if finish() was called before the server handshake finished.
        if (!serverReady && ws && ws.readyState === WS_OPEN) {
          let readyTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              new Promise<void>((resolve) => {
                resolveReadyWaiter = resolve;
              }),
              new Promise<void>((resolve) => {
                readyTimer = setTimeout(resolve, readyTimeoutMs);
                readyTimer.unref?.();
              }),
            ]);
          } finally {
            if (readyTimer !== null) clearTimeout(readyTimer);
            resolveReadyWaiter = null;
          }
        }

        if (closed || cancelled) return;

        drainQueuedText();
        maybeSendEndOfStream();

        if (!completeEmitted && ws && ws.readyState === WS_OPEN) {
          let eosTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              new Promise<void>((resolve) => {
                resolveEosWaiter = resolve;
              }),
              new Promise<void>((resolve) => {
                eosTimer = setTimeout(resolve, eosDrainTimeoutMs);
                eosTimer.unref?.();
              }),
            ]);
          } finally {
            if (eosTimer !== null) clearTimeout(eosTimer);
            resolveEosWaiter = null;
          }
        }

        clearDrainRetryTimer();
        clearIdleTimer();
        textQueue.clear();
        closed = true;
        serverReady = false;

        const activeWs = ws;
        ws = null;
        detachAndCloseTtsSocket(activeWs);

        if (!cancelled && !completeEmitted) {
          completeEmitted = true;
          callbacks.onComplete?.();
        }
        emitHealth('ready', true, `Gradium TTS completed (${options.language})`);
      })();
      return finishPromise;
    },

    cancel(): void {
      if (cancelled && closed) return;
      cancelled = true;
      closed = true;
      serverReady = false;
      clearDrainRetryTimer();
      clearIdleTimer();
      textQueue.clear();
      const activeWs = ws;
      ws = null;
      detachAndCloseTtsSocket(activeWs);
      settleWaiters();
    },
  };
}
