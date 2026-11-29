import type {
  AudioInput,
  Language,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  TranscriptionConnection,
} from '@arbio-station/voice-protocol';
import {
  AudioStreamTracker,
  BoundedQueue,
  GRADIUM_80MS_FRAME_BYTES_24K,
  GRADIUM_INPUT_SAMPLE_RATE,
  chunkPcmBytes,
  pcmToBase64,
  resamplePcm16Mono,
} from './audio.js';
import {
  ProviderError,
  nonEmpty,
  resolveGradiumEndpoints,
  sanitizeErrorMessage,
  toSafeErrorPayload,
} from './sanitize.js';
import {
  MAX_WS_BUFFERED_BYTES,
  WS_OPEN,
  decodeWsMessageData,
  defaultWebSocketFactory,
  type WebSocketFactory,
  type WebSocketLike,
} from './ws-transport.js';

const CONNECT_TIMEOUT_MS = 10_000;
const EOS_DRAIN_TIMEOUT_MS = 300;
const QUEUE_DRAIN_RETRY_MS = 100;
const MAX_STT_QUEUE_CHUNKS = 96;
const MAX_STT_QUEUE_BYTES = 512_000;
const MAX_STT_QUEUE_AGE_MS = 5_000;
const DEFAULT_UTTERANCE_SILENCE_MS = 1_100;
const MAX_BUFFERED_SEGMENT_CHARS = 220;
const GRADIUM_SUPPORTED_HINTS = new Set<string>(['en', 'de', 'fr', 'es', 'pt']);

export interface TranscriptionOptions {
  language: Language;
  role: 'guest' | 'human';
  participantId: string;
  modeEpoch: number;
}

export interface TranscriptionAdapterDeps {
  createWebSocket?: WebSocketFactory;
  connectTimeoutMs?: number;
  eosDrainTimeoutMs?: number;
  queueDrainIntervalMs?: number;
  utteranceSilenceMs?: number;
  autoDetectLanguage?: boolean;
  now?: () => number;
}

interface GradiumSttServerMessage {
  type?: string;
  text?: string;
  language?: string;
  detected_language?: string;
  language_code?: string;
  start_s?: number;
  stop_s?: number;
  vad?: Array<{ inactivity_prob?: number }>;
  flush_id?: number;
  message?: string;
  code?: number | string;
}

function parseContractLanguage(raw: string | undefined): Language | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const prefix = raw.trim().toLowerCase().slice(0, 2);
  if (prefix === 'en' || prefix === 'de' || prefix === 'fr' || prefix === 'it') {
    return prefix;
  }
  return undefined;
}

function extractMessageLanguage(msg: GradiumSttServerMessage): Language | undefined {
  return (
    parseContractLanguage(msg.language) ??
    parseContractLanguage(msg.detected_language) ??
    parseContractLanguage(msg.language_code)
  );
}

function resolveGradiumLanguageHint(
  language: string | undefined,
  autoDetect?: boolean
): string {
  if (autoDetect || !language) {
    return 'any';
  }
  const normalized = language.trim().toLowerCase();
  return GRADIUM_SUPPORTED_HINTS.has(normalized) ? normalized : 'any';
}

function appendSegmentToken(current: string, token: string): string {
  if (!current) return token;
  if (!token) return current;
  if (/\s$/.test(current) || /^\s/.test(token) || /^[,.;:!?)]/.test(token)) {
    return `${current}${token}`;
  }
  return `${current} ${token}`;
}

/**
 * Connects a streaming Gradium STT session (`wss://api.gradium.ai/api/speech/asr`)
 * for a single original speaker (`guest` or `human`).
 *
 * Uses the selected language hint when Gradium knows it (`en` | `de` | `fr`; Italian auto-detects) and falls back to
 * Gradium's documented `language: 'any'` auto-detection when unknown.
 * Strictly validates `participantId`, `role`, `modeEpoch`, and sequence continuity
 * so generated audio or other tracks can never contaminate source originals.
 */
export async function connectTranscription(
  config: ProviderConfig,
  options: TranscriptionOptions,
  callbacks: ProviderCallbacks,
  deps?: TranscriptionAdapterDeps
): Promise<TranscriptionConnection> {
  const healthId = 'gradium-stt';
  const healthLabel = 'Gradium Original STT';

  const emitHealth = (
    state: ProviderHealth['state'],
    configured: boolean,
    detail?: string
  ): void => {
    callbacks.onHealth({
      id: healthId,
      label: healthLabel,
      configured,
      state,
      detail,
    });
  };

  if (!nonEmpty(config.gradiumApiKey)) {
    const detail = 'Missing gradiumApiKey';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError('STT_UNCONFIGURED', `Gradium STT is not configured: ${detail}`);
  }

  let asrWsUrl: string;
  try {
    asrWsUrl = resolveGradiumEndpoints(config.gradiumUrl).asrWsUrl;
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err, config, 'Invalid Gradium STT endpoint');
    emitHealth('failed', false, safeMsg);
    throw err instanceof ProviderError
      ? err
      : new ProviderError('INVALID_PROVIDER_URL', safeMsg);
  }

  if (!nonEmpty(options.participantId)) {
    throw new ProviderError('STT_INVALID_OPTIONS', 'participantId is required for transcription');
  }

  const apiKey = config.gradiumApiKey.trim();
  const createWs = deps?.createWebSocket ?? defaultWebSocketFactory;
  const connectTimeoutMs = deps?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const eosDrainTimeoutMs = deps?.eosDrainTimeoutMs ?? EOS_DRAIN_TIMEOUT_MS;
  const clockNow = deps?.now ?? (() => Date.now());
  const queueDrainIntervalMs = Math.max(
    10,
    deps?.queueDrainIntervalMs ?? QUEUE_DRAIN_RETRY_MS
  );
  const utteranceSilenceMs = Math.max(
    50,
    deps?.utteranceSilenceMs ?? DEFAULT_UTTERANCE_SILENCE_MS
  );
  const fallbackLanguage: Language = parseContractLanguage(options.language) ?? 'en';
  const languageHint = resolveGradiumLanguageHint(options.language, deps?.autoDetectLanguage);

  const streamTracker = new AudioStreamTracker({
    modeEpoch: options.modeEpoch,
    allowEpochAdvance: true,
    expectedRole: options.role,
    expectedParticipantId: options.participantId,
  });

  let ws: WebSocketLike | null = null;
  let serverReady = false;
  let closing = false;
  let closed = false;
  let fatalFailed = false;
  let closePromise: Promise<void> | null = null;
  let resolveEosDrain: (() => void) | null = null;

  // Cumulative 24kHz PCM16 samples actually written to the Gradium STT socket
  // (direct sends + drained queue items), excluding queued-unsent or evicted frames.
  let sentInputSamplesAt24k = 0;
  let drainRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let drainingQueue = false;
  let lastEnqueuedAt: number | null = null;

  const getSentInputMs = (): number =>
    Math.round((sentInputSamplesAt24k / GRADIUM_INPUT_SAMPLE_RATE) * 1000);

  let segmentText = '';
  let streamDetectedLanguage: Language | undefined;
  let segmentLanguage: Language | undefined;
  let segmentStartMs: number | undefined;
  let segmentStopMs: number | undefined;
  let flushIdCounter = 0;
  let pendingSegmentFlushId: number | null = null;
  let consecutiveInactivitySteps = 0;
  let lastChunkWasPhrase = false;
  let utteranceCommitTimer: ReturnType<typeof setTimeout> | null = null;

  const clearUtteranceCommitTimer = (): void => {
    if (utteranceCommitTimer !== null) {
      clearTimeout(utteranceCommitTimer);
      utteranceCommitTimer = null;
    }
  };

  const audioQueue = new BoundedQueue<Uint8Array>({
    maxItems: MAX_STT_QUEUE_CHUNKS,
    maxBytes: MAX_STT_QUEUE_BYTES,
    maxAgeMs: MAX_STT_QUEUE_AGE_MS,
    now: clockNow,
    byteLengthOf: (chunk) => chunk.byteLength,
    onDrop: ({ reason, droppedCount }) => {
      if (closed) return;
      const msg = `STT audio queue dropped ${droppedCount} chunk(s) (${reason}) for ${options.role}`;
      emitHealth('degraded', true, msg);
      callbacks.onError({
        code: 'STT_QUEUE_OVERFLOW',
        message: msg,
      });
    },
  });

  const emitSegment = (final: boolean, explicitStopMs?: number): void => {
    const cleaned = segmentText.trim();
    if (!cleaned) {
      if (final) {
        segmentText = '';
        segmentLanguage = undefined;
        segmentStartMs = undefined;
        segmentStopMs = undefined;
        pendingSegmentFlushId = null;
      }
      return;
    }

    const startMs = segmentStartMs;
    const rawEndMs = explicitStopMs ?? segmentStopMs;
    const endMs =
      rawEndMs !== undefined
        ? startMs !== undefined
          ? Math.max(startMs, rawEndMs)
          : rawEndMs
        : final
          ? Math.max(startMs ?? 0, getSentInputMs())
          : undefined;

    // Stamp provider-reported language when present and representable in @arbio-station/voice-protocol Language;
    // otherwise fall back to the participant's configured Language (contract requires 'en'|'de'|'fr'|'it').
    const resolvedLanguage: Language =
      segmentLanguage ?? streamDetectedLanguage ?? fallbackLanguage;

    callbacks.onTranscript({
      participantId: options.participantId,
      role: options.role,
      kind: 'original',
      language: resolvedLanguage,
      text: cleaned,
      ...(startMs !== undefined ? { startMs } : {}),
      ...(endMs !== undefined ? { endMs } : {}),
      sourceIds: [],
      delivery: 'received',
      provider: 'gradium-stt',
      modeEpoch: streamTracker.activeEpoch,
      final,
    });

    if (final) {
      clearUtteranceCommitTimer();
      segmentText = '';
      segmentLanguage = undefined;
      segmentStartMs = undefined;
      segmentStopMs = undefined;
      pendingSegmentFlushId = null;
      consecutiveInactivitySteps = 0;
      lastChunkWasPhrase = false;
    }
  };

  const armUtteranceCommitTimer = (): void => {
    clearUtteranceCommitTimer();
    if (closing || closed || !segmentText.trim()) return;
    utteranceCommitTimer = setTimeout(() => {
      utteranceCommitTimer = null;
      if (!closed && segmentText.trim().length > 0) {
        emitSegment(true);
      }
    }, utteranceSilenceMs);
    utteranceCommitTimer.unref?.();
  };

  const sendJson = (payload: Record<string, unknown>): boolean => {
    if (!ws || ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      if (!closing && !closed) {
        const safe = toSafeErrorPayload(
          err,
          config,
          'STT_SEND_FAILED',
          'Failed to write frame to Gradium STT socket'
        );
        emitHealth('degraded', true, safe.message);
        callbacks.onError(safe);
      }
      return false;
    }
  };

  const sendAudioChunk = (chunk: Uint8Array): boolean => {
    const sent = sendJson({
      type: 'audio',
      audio: pcmToBase64(chunk),
    });
    if (sent) {
      sentInputSamplesAt24k += chunk.byteLength / 2;
    }
    return sent;
  };

  const clearDrainRetryTimer = (): void => {
    if (drainRetryTimer !== null) {
      clearTimeout(drainRetryTimer);
      drainRetryTimer = null;
    }
  };

  function scheduleDrainRetryIfNeeded(): void {
    if (
      closing ||
      closed ||
      !serverReady ||
      !ws ||
      ws.readyState !== WS_OPEN ||
      audioQueue.size === 0
    ) {
      clearDrainRetryTimer();
      return;
    }
    if (drainRetryTimer !== null) {
      return;
    }
    drainRetryTimer = setTimeout(() => {
      drainRetryTimer = null;
      drainQueuedAudio();
    }, queueDrainIntervalMs);
  }

  function drainQueuedAudio(): void {
    if (drainingQueue) {
      return;
    }
    if (!serverReady || closing || closed || !ws || ws.readyState !== WS_OPEN) {
      if (closing || closed || !ws || ws.readyState !== WS_OPEN) {
        clearDrainRetryTimer();
      }
      return;
    }

    drainingQueue = true;
    try {
      while (audioQueue.size > 0) {
        if ((ws.bufferedAmount ?? 0) > MAX_WS_BUFFERED_BYTES) {
          if (
            lastEnqueuedAt !== null &&
            clockNow() - lastEnqueuedAt > MAX_STT_QUEUE_AGE_MS &&
            audioQueue.oldestAgeMs > MAX_STT_QUEUE_AGE_MS
          ) {
            const remaining = audioQueue.drain();
            for (const item of remaining) {
              audioQueue.push(item);
            }
          }
          break;
        }
        const chunk = audioQueue.shift();
        if (!chunk) break;
        if (!sendAudioChunk(chunk)) {
          break;
        }
      }
      if (audioQueue.size === 0) {
        lastEnqueuedAt = null;
      }
    } finally {
      drainingQueue = false;
      scheduleDrainRetryIfNeeded();
    }
  }

  const handleServerMessage = (raw: Buffer | ArrayBuffer | Buffer[] | string): void => {
    if (closed) return;

    let msg: GradiumSttServerMessage;
    try {
      msg = JSON.parse(decodeWsMessageData(raw)) as GradiumSttServerMessage;
    } catch {
      callbacks.onError({
        code: 'STT_PROTOCOL_ERROR',
        message: 'Received malformed JSON message from Gradium STT',
      });
      return;
    }

    const detectedLang = extractMessageLanguage(msg);
    if (detectedLang) {
      streamDetectedLanguage = detectedLang;
      segmentLanguage = detectedLang;
    }

    switch (msg.type) {
      case 'ready': {
        serverReady = true;
        if (!closing) {
          emitHealth(
            'active',
            true,
            `Gradium STT active (${options.role}, language=${languageHint})`
          );
          drainQueuedAudio();
        }
        break;
      }

      case 'text': {
        if (typeof msg.text === 'string' && msg.text.trim().length > 0) {
          clearUtteranceCommitTimer();
          const trimmedToken = msg.text.trim();
          lastChunkWasPhrase =
            trimmedToken.split(/\s+/).length >= 2 || /[.!?…]\s*$/u.test(trimmedToken);
          if (segmentStartMs === undefined) {
            segmentStartMs =
              typeof msg.start_s === 'number' && Number.isFinite(msg.start_s) && msg.start_s >= 0
                ? Math.round(msg.start_s * 1000)
                : getSentInputMs();
          }
          if (typeof msg.stop_s === 'number' && Number.isFinite(msg.stop_s) && msg.stop_s >= 0) {
            segmentStopMs = Math.round(msg.stop_s * 1000);
          }
          segmentText = appendSegmentToken(segmentText, msg.text);
          consecutiveInactivitySteps = 0;
          emitSegment(false);
        }
        break;
      }

      case 'end_text': {
        const stopMs =
          typeof msg.stop_s === 'number' && Number.isFinite(msg.stop_s) && msg.stop_s >= 0
            ? Math.round(msg.stop_s * 1000)
            : undefined;
        if (stopMs !== undefined) {
          segmentStopMs = stopMs;
        }
        // Gradium ASR emits `end_text` after each individual word's alignment span.
        // Commit immediately only when we have sentence-ending punctuation, a multi-word phrase chunk,
        // or a long clause; otherwise keep growing one live sentence until VAD silence or pause timeout.
        const endsWithSentencePunct = /[.!?…]\s*$/u.test(segmentText);
        if (
          endsWithSentencePunct ||
          lastChunkWasPhrase ||
          segmentText.length >= MAX_BUFFERED_SEGMENT_CHARS ||
          closing
        ) {
          emitSegment(true, stopMs);
        } else if (segmentText.trim().length > 0) {
          armUtteranceCommitTimer();
        }
        break;
      }

      case 'step': {
        if (segmentText.trim().length > 0 && pendingSegmentFlushId === null && !closing) {
          const vadEntries = Array.isArray(msg.vad) ? msg.vad : [];
          const longestHorizon = vadEntries[vadEntries.length - 1];
          const inactivity = longestHorizon?.inactivity_prob ?? 0;
          if (inactivity > 0.75) {
            consecutiveInactivitySteps += 1;
            if (consecutiveInactivitySteps >= 4) {
              flushIdCounter += 1;
              pendingSegmentFlushId = flushIdCounter;
              sendJson({ type: 'flush', flush_id: pendingSegmentFlushId });
            }
          } else {
            consecutiveInactivitySteps = 0;
          }
        }
        break;
      }

      case 'flushed': {
        if (segmentText.trim().length > 0) {
          emitSegment(true);
        }
        break;
      }

      case 'end_of_stream': {
        if (segmentText.trim().length > 0) {
          emitSegment(true);
        }
        resolveEosDrain?.();
        resolveEosDrain = null;
        break;
      }

      case 'error': {
        const safeMsg = sanitizeErrorMessage(
          msg.message || `Gradium STT error (${String(msg.code ?? 'unknown')})`,
          config,
          'Gradium STT stream error'
        );
        abortFatalTransport('STT_STREAM_ERROR', safeMsg, 'failed');
        break;
      }

      default:
        break;
    }
  };

  function detachAndCloseSocket(sock: WebSocketLike | null): void {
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

  function abortFatalTransport(
    errorCode: string,
    errorMessage: string,
    healthState: 'failed' | 'degraded' = 'failed',
    healthDetail = errorMessage
  ): void {
    clearUtteranceCommitTimer();
    clearDrainRetryTimer();
    audioQueue.clear();
    lastEnqueuedAt = null;
    serverReady = false;

    const wasActiveLifecycle = !closing && !closed;
    if (wasActiveLifecycle) {
      if (segmentText.trim().length > 0) {
        emitSegment(true);
      }
      closed = true;
      fatalFailed = true;
    }

    const failedWs = ws;
    ws = null;
    detachAndCloseSocket(failedWs);

    resolveEosDrain?.();
    resolveEosDrain = null;

    if (wasActiveLifecycle) {
      emitHealth(healthState, true, healthDetail);
      callbacks.onError({
        code: errorCode,
        message: errorMessage,
      });
    }
  }

  emitHealth('connecting', true, `Connecting Gradium STT (${options.role})`);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      closed = true;
      const failedWs = ws;
      ws = null;
      detachAndCloseSocket(failedWs);
      const msg = 'Timed out connecting to Gradium STT WebSocket';
      emitHealth('failed', true, msg);
      reject(new ProviderError('STT_CONNECT_TIMEOUT', msg));
    }, connectTimeoutMs);

    try {
      ws = createWs(asrWsUrl, { 'x-api-key': apiKey });
    } catch (err) {
      clearTimeout(timer);
      closed = true;
      const safeMsg = sanitizeErrorMessage(err, config, 'Failed to initialize Gradium STT socket');
      emitHealth('failed', true, safeMsg);
      reject(new ProviderError('STT_CONNECT_FAILED', safeMsg));
      return;
    }

    ws.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sendJson({
        type: 'setup',
        model_name: 'default',
        input_format: 'pcm',
        json_config: {
          language: languageHint,
          delay_in_frames: 10,
        },
      });
      resolve();
    });

    ws.on('message', handleServerMessage);

    ws.on('error', (err: Error) => {
      const safeMsg = sanitizeErrorMessage(err, config, 'Gradium STT WebSocket error');
      if (!settled) {
        settled = true;
        closed = true;
        fatalFailed = true;
        clearTimeout(timer);
        clearDrainRetryTimer();
        audioQueue.clear();
        lastEnqueuedAt = null;
        const failedWs = ws;
        ws = null;
        detachAndCloseSocket(failedWs);
        emitHealth('failed', true, safeMsg);
        reject(new ProviderError('STT_CONNECT_FAILED', safeMsg));
        return;
      }
      abortFatalTransport('STT_SOCKET_ERROR', safeMsg, 'failed');
    });

    ws.on('close', (code: number, reason: Buffer | string) => {
      clearDrainRetryTimer();
      const reasonText =
        typeof reason === 'string' ? reason : Buffer.isBuffer(reason) ? reason.toString('utf8') : '';
      const safeReason = sanitizeErrorMessage(
        reasonText || `Socket closed (${code})`,
        config,
        'Gradium STT WebSocket closed'
      );

      if (!settled) {
        settled = true;
        closed = true;
        fatalFailed = true;
        clearTimeout(timer);
        audioQueue.clear();
        lastEnqueuedAt = null;
        const failedWs = ws;
        ws = null;
        detachAndCloseSocket(failedWs);
        emitHealth('failed', true, safeReason);
        reject(new ProviderError('STT_CONNECT_CLOSED', safeReason));
        return;
      }

      if (!closing && !closed) {
        abortFatalTransport(
          'STT_DISCONNECTED',
          `Original transcription interrupted (${options.role}): ${safeReason}`,
          'degraded',
          safeReason
        );
        return;
      }

      resolveEosDrain?.();
      resolveEosDrain = null;
    });
  });

  return {
    sendAudio(frame: AudioInput): void {
      if (closing || closed) return;

      if (frame.modeEpoch > streamTracker.activeEpoch && segmentText.trim().length > 0) {
        emitSegment(true);
      }
      const check = streamTracker.accept(frame);
      if (!check.ok) {
        if (check.reason === 'invalid_pcm' || check.reason === 'invalid_sample_rate') {
          callbacks.onError({
            code: 'STT_INVALID_AUDIO',
            message: check.detail,
          });
        }
        return;
      }

      if (check.sequenceGap > 0) {
        const gapMsg = `Missing ${check.sequenceGap} audio frame(s) on ${options.role} original STT`;
        emitHealth('degraded', true, gapMsg);
        callbacks.onError({
          code: 'STT_AUDIO_GAP',
          message: gapMsg,
        });
      }

      const pcm24k =
        frame.sampleRate === GRADIUM_INPUT_SAMPLE_RATE
          ? frame.pcm
          : resamplePcm16Mono(frame.pcm, frame.sampleRate, GRADIUM_INPUT_SAMPLE_RATE);

      const chunks = chunkPcmBytes(pcm24k, GRADIUM_80MS_FRAME_BYTES_24K);
      for (const chunk of chunks) {
        if (
          serverReady &&
          audioQueue.size === 0 &&
          ws &&
          ws.readyState === WS_OPEN &&
          (ws.bufferedAmount ?? 0) <= MAX_WS_BUFFERED_BYTES
        ) {
          sendAudioChunk(chunk);
        } else if (audioQueue.push(chunk)) {
          lastEnqueuedAt = clockNow();
        }
      }

      if (serverReady && audioQueue.size > 0) {
        drainQueuedAudio();
      }
    },

    close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }
      closePromise = (async () => {
        if (closed) {
          closing = true;
          audioQueue.clear();
          lastEnqueuedAt = null;
          clearDrainRetryTimer();
          const leftoverWs = ws;
          ws = null;
          detachAndCloseSocket(leftoverWs);
          if (!fatalFailed) {
            emitHealth('ready', true, `Gradium STT closed (${options.role})`);
          }
          return;
        }

        closing = true;
        clearUtteranceCommitTimer();
        audioQueue.clear();
        lastEnqueuedAt = null;
        clearDrainRetryTimer();

        const activeWs = ws;
        if (activeWs && activeWs.readyState === WS_OPEN) {
          const eosWait = new Promise<void>((resolve) => {
            resolveEosDrain = resolve;
          });
          flushIdCounter += 1;
          sendJson({ type: 'flush', flush_id: flushIdCounter });
          sendJson({ type: 'end_of_stream' });

          let eosTimeout: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              eosWait,
              new Promise<void>((resolve) => {
                eosTimeout = setTimeout(resolve, eosDrainTimeoutMs);
              }),
            ]);
          } finally {
            if (eosTimeout !== null) {
              clearTimeout(eosTimeout);
            }
          }
        }

        if (segmentText.trim().length > 0) {
          emitSegment(true);
        }

        closed = true;
        serverReady = false;
        clearDrainRetryTimer();
        resolveEosDrain = null;
        ws = null;
        detachAndCloseSocket(activeWs);

        if (!fatalFailed) {
          emitHealth('ready', true, `Gradium STT closed (${options.role})`);
        }
      })();
      return closePromise;
    },
  };
}
