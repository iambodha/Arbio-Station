import type {
  AudioInput,
  Language,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  TranslationConnection,
} from '@arbio-station/voice-contracts';
import {
  AudioStreamTracker,
  BoundedQueue,
  GRADIUM_80MS_FRAME_BYTES_24K,
  GRADIUM_INPUT_SAMPLE_RATE,
  GRADIUM_OUTPUT_PCM_FORMAT,
  GRADIUM_OUTPUT_SAMPLE_RATE,
  base64ToPcm,
  chunkPcmBytes,
  normalizeOutputSampleRate,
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
const CLOSE_DRAIN_TIMEOUT_MS = 250;
const QUEUE_DRAIN_RETRY_MS = 100;

const MAX_INPUT_AUDIO_CHUNKS = 96;
const MAX_INPUT_AUDIO_BYTES = 512_000;
const MAX_INPUT_AUDIO_AGE_MS = 4_000;

const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const PRE_INTERRUPT_MARGIN_MS = 160;

/**
 * Authenticated Gradium public catalog voice IDs for each supported target language.
 * These are public voice identifiers (not credentials) and may be overridden via
 * configuration or per-stream options (`gradiumVoices.it`, `targetVoices.it`, or `voiceId`).
 * Italian falls back to the multilingual Romance catalog voice so `lang = 'it'` sessions
 * translate into Italian (`target_language: 'it'`) without crashing or falling back to English.
 */
export const GRADIUM_TARGET_VOICES: Readonly<Record<Language, string>> = {
  en: 'vjFyp2BcCyTlUmYb', // Everly: authenticated public English catalog voice
  de: 'KTGOT2zKx4qk7BbF', // Carlotta: authenticated public German catalog voice
  fr: 'm8gFF1h4OyN25fRO', // Clémence: authenticated public French catalog voice
  it: 'm8gFF1h4OyN25fRO', // Multilingual Romance fallback voice when no explicit Italian voice_id is configured
};

export interface TranslationProviderConfig extends ProviderConfig {
  gradiumVoices?: Partial<Record<Language, string>>;
}

export interface TranslationOptions {
  sourceLanguage: Language;
  targetLanguage: Language;
  sourceRole: 'guest' | 'human';
  participantId: string;
  modeEpoch: number;
  voiceId?: string;
}

export interface TranslationAdapterDeps {
  createWebSocket?: WebSocketFactory;
  targetVoices?: Partial<Record<Language, string>>;
  connectTimeoutMs?: number;
  closeDrainTimeoutMs?: number;
  queueDrainIntervalMs?: number;
  now?: () => number;
}

interface GradiumS2SWireMessage {
  type?: string;
  text?: string;
  audio?: string;
  start_s?: number;
  stop_s?: number;
  sample_rate?: number;
  message?: string;
  code?: number | string;
}

function appendTokens(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;
  if (/\s$/.test(existing) || /^\s/.test(incoming) || /^[,.;:!?)]/.test(incoming)) {
    return `${existing}${incoming}`;
  }
  return `${existing} ${incoming}`;
}

function resolveTargetVoiceId(
  config: TranslationProviderConfig,
  options: TranslationOptions,
  deps?: TranslationAdapterDeps
): string {
  const explicitOverride =
    options.voiceId ??
    deps?.targetVoices?.[options.targetLanguage] ??
    config.gradiumVoices?.[options.targetLanguage];

  if (explicitOverride !== undefined) {
    const trimmed = typeof explicitOverride === 'string' ? explicitOverride.trim() : '';
    if (!VOICE_ID_PATTERN.test(trimmed)) {
      throw new ProviderError(
        'TRANSLATION_INVALID_OPTIONS',
        'Configured Gradium voice_id override has an invalid format'
      );
    }
    return trimmed;
  }

  const defaultVoice = GRADIUM_TARGET_VOICES[options.targetLanguage];
  if (!defaultVoice) {
    throw new ProviderError(
      'TRANSLATION_INVALID_OPTIONS',
      `Unsupported targetLanguage for Gradium S2S: ${String(options.targetLanguage)}; configure an explicit voice_id`
    );
  }

  return defaultVoice;
}

function detachAndCloseSocket(sock: WebSocketLike | null | undefined): void {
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

async function openSocketWithTimeout(
  createWs: WebSocketFactory,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  config: ProviderConfig,
  label: string
): Promise<WebSocketLike> {
  return new Promise<WebSocketLike>((resolve, reject) => {
    let ws: WebSocketLike | null = null;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const failedWs = ws;
      ws = null;
      detachAndCloseSocket(failedWs);
      reject(new ProviderError('TRANSLATION_CONNECT_TIMEOUT', `Timed out connecting to ${label}`));
    }, timeoutMs);

    try {
      ws = createWs(url, headers);
    } catch (err) {
      clearTimeout(timer);
      reject(
        new ProviderError(
          'TRANSLATION_CONNECT_FAILED',
          sanitizeErrorMessage(err, config, `Failed to initialize ${label}`)
        )
      );
      return;
    }

    ws.on('open', () => {
      if (settled || !ws) return;
      settled = true;
      clearTimeout(timer);
      ws.removeAllListeners?.();
      resolve(ws);
    });

    ws.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const failedWs = ws;
      ws = null;
      detachAndCloseSocket(failedWs);
      reject(
        new ProviderError(
          'TRANSLATION_CONNECT_FAILED',
          sanitizeErrorMessage(err, config, `${label} connection error`)
        )
      );
    });

    ws.on('close', (code: number, reason: Buffer | string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const failedWs = ws;
      ws = null;
      detachAndCloseSocket(failedWs);
      const reasonStr =
        typeof reason === 'string' ? reason : Buffer.isBuffer(reason) ? reason.toString('utf8') : '';
      reject(
        new ProviderError(
          'TRANSLATION_CONNECT_CLOSED',
          sanitizeErrorMessage(
            reasonStr || `${label} closed during setup (${code})`,
            config,
            `${label} closed during setup`
          )
        )
      );
    });
  });
}

/**
 * Connects one directional continuous native Gradium speech-to-speech (`s2s-translate`)
 * stream (`guest -> human` or `human -> guest`).
 *
 * Human interpretation unconditionally uses Gradium native S2S (`wss://api.gradium.ai/api/speech/s2s`),
 * completely independent from Google API keys or supervisor/voice models.
 * Both directions operate as independent concurrent streams, never emit `kind: 'original'`,
 * and never feed generated audio back into STT.
 */
export async function connectTranslation(
  config: TranslationProviderConfig,
  options: TranslationOptions,
  callbacks: ProviderCallbacks,
  deps?: TranslationAdapterDeps
): Promise<TranslationConnection> {
  const recipient: 'guest' | 'human' = options.sourceRole === 'guest' ? 'human' : 'guest';
  const directionLabel = `${options.sourceRole}(${options.sourceLanguage})->${recipient}(${options.targetLanguage})`;

  const emitHealth = (
    state: ProviderHealth['state'],
    configured: boolean,
    detail?: string
  ): void => {
    callbacks.onHealth({
      id: 'translation',
      label: 'Live Speech Translation',
      configured,
      state,
      detail,
    });
  };

  if (!nonEmpty(config.gradiumApiKey)) {
    const detail = 'Missing gradiumApiKey for Gradium S2S translation';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError(
      'TRANSLATION_UNCONFIGURED',
      `Live speech translation is not configured: ${detail}`
    );
  }

  let s2sWsUrl: string;
  try {
    s2sWsUrl = resolveGradiumEndpoints(config.gradiumUrl).s2sWsUrl;
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err, config, 'Invalid Gradium endpoint URL');
    emitHealth('failed', false, safeMsg);
    throw err instanceof ProviderError
      ? err
      : new ProviderError('INVALID_PROVIDER_URL', safeMsg);
  }

  if (!nonEmpty(options.participantId)) {
    throw new ProviderError(
      'TRANSLATION_INVALID_OPTIONS',
      'participantId is required for translation'
    );
  }

  const voiceId = resolveTargetVoiceId(config, options, deps);
  const gradiumApiKey = config.gradiumApiKey.trim();
  const createWs = deps?.createWebSocket ?? defaultWebSocketFactory;
  const connectTimeoutMs = deps?.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const closeDrainTimeoutMs = deps?.closeDrainTimeoutMs ?? CLOSE_DRAIN_TIMEOUT_MS;
  const clockNow = deps?.now ?? (() => Date.now());
  const queueDrainIntervalMs = Math.max(
    10,
    deps?.queueDrainIntervalMs ?? QUEUE_DRAIN_RETRY_MS
  );

  const streamTracker = new AudioStreamTracker({
    modeEpoch: options.modeEpoch,
    expectedRole: options.sourceRole,
    expectedParticipantId: options.participantId,
  });

  let ws: WebSocketLike | null = null;
  let serverReady = false;
  let closing = false;
  let closed = false;
  let fatalFailed = false;
  let closePromise: Promise<void> | null = null;
  let resolveEosDrain: (() => void) | null = null;

  let outputSampleRate = GRADIUM_OUTPUT_SAMPLE_RATE;
  let segmentOpen = false;
  let suppressInterruptedSegmentText = false;
  let suppressAudio = false;
  // Cumulative 24kHz PCM16 samples actually written to the Gradium S2S socket
  // (direct sends + drained queue items). Excludes queued-unsent, cleared, and
  // overflow-evicted frames that never reached the server.
  let sentInputSamplesAt24k = 0;
  let interruptedAtSentInputMs = 0;
  let drainRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let drainingQueue = false;
  let lastEnqueuedAt: number | null = null;

  const getSentInputMs = (): number =>
    Math.round((sentInputSamplesAt24k / GRADIUM_INPUT_SAMPLE_RATE) * 1000);

  let partialTranslationText = '';
  let partialStartMs: number | undefined;
  let partialStopMs: number | undefined;

  const inputAudioQueue = new BoundedQueue<Uint8Array>({
    maxItems: MAX_INPUT_AUDIO_CHUNKS,
    maxBytes: MAX_INPUT_AUDIO_BYTES,
    maxAgeMs: MAX_INPUT_AUDIO_AGE_MS,
    now: clockNow,
    byteLengthOf: (chunk) => chunk.byteLength,
    onDrop: ({ reason, droppedCount }) => {
      if (closed) return;
      const msg = `Gradium S2S input queue dropped ${droppedCount} chunk(s) (${reason}) [${directionLabel}]`;
      emitHealth('degraded', true, msg);
      callbacks.onError({ code: 'TRANSLATION_QUEUE_OVERFLOW', message: msg });
    },
  });

  const sendJson = (payload: Record<string, unknown>): boolean => {
    if (!ws || ws.readyState !== WS_OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      if (!closing && !closed) {
        const safe = toSafeErrorPayload(
          err,
          config,
          'TRANSLATION_S2S_SEND_FAILED',
          'Gradium S2S send failed'
        );
        emitHealth('degraded', true, safe.message);
        callbacks.onError(safe);
      }
      return false;
    }
  };

  const sendAudioChunk = (chunk: Uint8Array): boolean => {
    const sent = sendJson({ type: 'audio', audio: pcmToBase64(chunk) });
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
      inputAudioQueue.size === 0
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
      while (inputAudioQueue.size > 0) {
        if ((ws.bufferedAmount ?? 0) > MAX_WS_BUFFERED_BYTES) {
          if (
            lastEnqueuedAt !== null &&
            clockNow() - lastEnqueuedAt > MAX_INPUT_AUDIO_AGE_MS &&
            inputAudioQueue.oldestAgeMs > MAX_INPUT_AUDIO_AGE_MS
          ) {
            const remaining = inputAudioQueue.drain();
            for (const item of remaining) {
              inputAudioQueue.push(item);
            }
          }
          break;
        }
        const chunk = inputAudioQueue.shift();
        if (!chunk) break;
        if (!sendAudioChunk(chunk)) {
          break;
        }
      }
      if (inputAudioQueue.size === 0) {
        lastEnqueuedAt = null;
      }
    } finally {
      drainingQueue = false;
      scheduleDrainRetryIfNeeded();
    }
  }

  const flushPartialTranscript = (
    delivery: 'generated' | 'interrupted',
    final: boolean,
    explicitStopMs?: number
  ): void => {
    const cleaned = partialTranslationText.trim();
    if (!cleaned) {
      if (final) {
        partialTranslationText = '';
        partialStartMs = undefined;
        partialStopMs = undefined;
      }
      return;
    }
    const rawStopMs = explicitStopMs ?? partialStopMs;
    const endMs =
      rawStopMs !== undefined && partialStartMs !== undefined
        ? Math.max(partialStartMs, rawStopMs)
        : rawStopMs;

    callbacks.onTranscript({
      participantId: options.participantId,
      role: options.sourceRole,
      kind: 'translation',
      language: options.targetLanguage,
      text: cleaned,
      ...(partialStartMs !== undefined ? { startMs: partialStartMs } : {}),
      ...(endMs !== undefined ? { endMs } : {}),
      sourceIds: [],
      delivery,
      recipient,
      provider: 'gradium-s2s',
      modeEpoch: options.modeEpoch,
      final,
    });
    if (final) {
      partialTranslationText = '';
      partialStartMs = undefined;
      partialStopMs = undefined;
    }
  };

  const abortFatalTransport = (
    errorCode: string,
    errorMessage: string,
    healthDetail = errorMessage
  ): void => {
    suppressAudio = true;
    clearDrainRetryTimer();
    inputAudioQueue.clear();
    lastEnqueuedAt = null;
    serverReady = false;

    const wasActiveLifecycle = !closing && !closed;
    if (wasActiveLifecycle) {
      if (!suppressInterruptedSegmentText) {
        flushPartialTranscript('interrupted', true);
      } else {
        suppressInterruptedSegmentText = false;
        partialTranslationText = '';
        partialStartMs = undefined;
        partialStopMs = undefined;
      }
      segmentOpen = false;
      closed = true;
      fatalFailed = true;
    }

    const failedWs = ws;
    ws = null;
    detachAndCloseSocket(failedWs);

    resolveEosDrain?.();
    resolveEosDrain = null;

    if (wasActiveLifecycle) {
      emitHealth('failed', true, healthDetail);
      callbacks.onError({ code: errorCode, message: errorMessage });
    }
  };

  emitHealth('connecting', true, `Connecting Gradium S2S [${directionLabel}]`);

  try {
    ws = await openSocketWithTimeout(
      createWs,
      s2sWsUrl,
      { 'x-api-key': gradiumApiKey },
      connectTimeoutMs,
      config,
      'Gradium S2S'
    );
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err, config, 'Failed to connect Gradium S2S');
    emitHealth('failed', true, safeMsg);
    throw err instanceof ProviderError
      ? err
      : new ProviderError('TRANSLATION_CONNECT_FAILED', safeMsg);
  }

  ws.on('message', (raw) => {
    if (closed) return;
    let msg: GradiumS2SWireMessage;
    try {
      msg = JSON.parse(decodeWsMessageData(raw)) as GradiumS2SWireMessage;
    } catch {
      callbacks.onError({
        code: 'TRANSLATION_PROTOCOL_ERROR',
        message: 'Malformed JSON from Gradium S2S',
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
        if (!closing) {
          emitHealth(
            'active',
            true,
            `Gradium S2S (s2s-translate) active [${directionLabel}; native duplex stream]`
          );
          drainQueuedAudio();
        }
        break;
      }

      case 'text': {
        if (typeof msg.text !== 'string' || msg.text.trim().length === 0) {
          break;
        }

        // Trailing text tokens belonging to an already-interrupted segment must not
        // lift audio suppression or emit a fresh 'generated' transcript.
        if (suppressInterruptedSegmentText) {
          break;
        }

        const msgStartMs =
          typeof msg.start_s === 'number' && Number.isFinite(msg.start_s) && msg.start_s >= 0
            ? Math.round(msg.start_s * 1000)
            : undefined;
        const msgStopMs =
          typeof msg.stop_s === 'number' && Number.isFinite(msg.stop_s) && msg.stop_s >= 0
            ? Math.round(msg.stop_s * 1000)
            : undefined;

        // ASSUMPTION / LIVE-VALIDATION UNCERTAINTY:
        // Comparing `msgStartMs` against `interruptedAtSentInputMs` assumes Gradium S2S
        // `start_s` reflects cumulative server-received input stream seconds (matching ASR).
        // Whether S2S `start_s`/`stop_s` instead reference output timeline or whether a new
        // segment's opening audio can precede its first `text` token is not offline-verified;
        // if `start_s` is omitted, preserve existing lift-on-next-segment-text behavior.
        if (
          suppressAudio &&
          msgStartMs !== undefined &&
          msgStartMs + PRE_INTERRUPT_MARGIN_MS < interruptedAtSentInputMs
        ) {
          segmentOpen = true;
          suppressInterruptedSegmentText = true;
          break;
        }

        suppressAudio = false;
        segmentOpen = true;
        if (partialStartMs === undefined && msgStartMs !== undefined) {
          partialStartMs = msgStartMs;
        }
        if (msgStopMs !== undefined) {
          partialStopMs = msgStopMs;
        }
        partialTranslationText = appendTokens(partialTranslationText, msg.text);

        callbacks.onTranscript({
          participantId: options.participantId,
          role: options.sourceRole,
          kind: 'translation',
          language: options.targetLanguage,
          text: partialTranslationText.trim(),
          ...(partialStartMs !== undefined ? { startMs: partialStartMs } : {}),
          sourceIds: [],
          delivery: 'partial',
          recipient,
          provider: 'gradium-s2s',
          modeEpoch: options.modeEpoch,
          final: false,
        });
        break;
      }

      case 'end_text': {
        const stopMs =
          typeof msg.stop_s === 'number' && Number.isFinite(msg.stop_s) && msg.stop_s >= 0
            ? Math.round(msg.stop_s * 1000)
            : partialStopMs;
        segmentOpen = false;
        if (suppressInterruptedSegmentText) {
          // End of the interrupted segment's text: lift text suppression for future segments,
          // while keeping suppressAudio active so trailing TTS chunks of this ended segment are dropped.
          suppressInterruptedSegmentText = false;
          partialTranslationText = '';
          partialStartMs = undefined;
          partialStopMs = undefined;
          break;
        }
        flushPartialTranscript(
          closing || suppressAudio ? 'interrupted' : 'generated',
          true,
          stopMs
        );
        break;
      }

      case 'audio': {
        if (!msg.audio || suppressAudio || closing || closed) {
          break;
        }
        try {
          const rawPcm = base64ToPcm(msg.audio);
          const normalized = normalizeOutputSampleRate(rawPcm, outputSampleRate);
          callbacks.onAudio({
            pcm: normalized.pcm,
            sampleRate: normalized.sampleRate,
            modeEpoch: options.modeEpoch,
            recipient,
            source: 'translation',
          });
        } catch (err) {
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'TRANSLATION_AUDIO_DECODE_ERROR',
              'Invalid PCM chunk from Gradium S2S'
            )
          );
        }
        break;
      }

      case 'end_of_stream': {
        segmentOpen = false;
        if (!suppressInterruptedSegmentText) {
          flushPartialTranscript(
            closing || suppressAudio ? 'interrupted' : 'generated',
            true
          );
        } else {
          suppressInterruptedSegmentText = false;
          partialTranslationText = '';
          partialStartMs = undefined;
          partialStopMs = undefined;
        }
        callbacks.onOutputComplete?.();
        resolveEosDrain?.();
        resolveEosDrain = null;
        break;
      }

      case 'error': {
        const safeMsg = sanitizeErrorMessage(
          msg.message || `Gradium S2S error (${String(msg.code ?? 'unknown')})`,
          config,
          'Gradium S2S stream error'
        );
        abortFatalTransport('TRANSLATION_S2S_ERROR', safeMsg);
        break;
      }

      default:
        break;
    }
  });

  ws.on('error', (err: Error) => {
    const safeMsg = sanitizeErrorMessage(err, config, 'Gradium S2S socket error');
    abortFatalTransport('TRANSLATION_SOCKET_ERROR', safeMsg);
  });

  ws.on('close', (code: number, reason: Buffer | string) => {
    clearDrainRetryTimer();
    if (!closing && !closed) {
      const reasonStr =
        typeof reason === 'string' ? reason : Buffer.isBuffer(reason) ? reason.toString('utf8') : '';
      const safeReason = sanitizeErrorMessage(
        reasonStr || `Gradium S2S closed (${code})`,
        config,
        'Gradium S2S closed'
      );
      abortFatalTransport(
        'TRANSLATION_DISCONNECTED',
        `${directionLabel}: ${safeReason}`,
        safeReason
      );
      return;
    }
    resolveEosDrain?.();
    resolveEosDrain = null;
  });

  // Preserve live-verified four-stream PCM format pairing ('pcm' input, 'pcm_24000' output)
  // and authenticated target-language catalog voice IDs (with optional overrides).
  sendJson({
    type: 'setup',
    model_name: 's2s-translate',
    stt_model_name: 'stt-translate',
    tts_model_name: 'default',
    input_format: 'pcm',
    output_format: GRADIUM_OUTPUT_PCM_FORMAT,
    voice_id: voiceId,
    json_config: {
      target_language: options.targetLanguage,
    },
  });

  return {
    sendAudio(frame: AudioInput): void {
      if (closing || closed) return;

      const check = streamTracker.accept(frame);
      if (!check.ok) {
        if (check.reason === 'invalid_pcm' || check.reason === 'invalid_sample_rate') {
          callbacks.onError({
            code: 'TRANSLATION_INVALID_AUDIO',
            message: check.detail,
          });
        }
        return;
      }

      if (check.sequenceGap > 0) {
        const gapMsg = `Missing ${check.sequenceGap} audio frame(s) on ${directionLabel}`;
        emitHealth('degraded', true, gapMsg);
        callbacks.onError({
          code: 'TRANSLATION_AUDIO_GAP',
          message: gapMsg,
        });
      }

      const pcm24k =
        frame.sampleRate === GRADIUM_INPUT_SAMPLE_RATE
          ? frame.pcm
          : resamplePcm16Mono(frame.pcm, frame.sampleRate, GRADIUM_INPUT_SAMPLE_RATE);

      for (const chunk of chunkPcmBytes(pcm24k, GRADIUM_80MS_FRAME_BYTES_24K)) {
        if (
          serverReady &&
          inputAudioQueue.size === 0 &&
          ws &&
          ws.readyState === WS_OPEN &&
          (ws.bufferedAmount ?? 0) <= MAX_WS_BUFFERED_BYTES
        ) {
          sendAudioChunk(chunk);
        } else if (inputAudioQueue.push(chunk)) {
          lastEnqueuedAt = clockNow();
        }
      }

      if (serverReady && inputAudioQueue.size > 0) {
        drainQueuedAudio();
      }
    },

    interrupt(): void {
      if (closing || closed) return;
      inputAudioQueue.clear();
      lastEnqueuedAt = null;
      clearDrainRetryTimer();
      interruptedAtSentInputMs = getSentInputMs();
      flushPartialTranscript('interrupted', true);
      if (segmentOpen) {
        suppressInterruptedSegmentText = true;
      }
      suppressAudio = true;
    },

    close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }
      closePromise = (async () => {
        if (closed) {
          closing = true;
          suppressAudio = true;
          inputAudioQueue.clear();
          lastEnqueuedAt = null;
          clearDrainRetryTimer();
          const leftoverWs = ws;
          ws = null;
          detachAndCloseSocket(leftoverWs);
          if (!fatalFailed) {
            emitHealth('ready', true, `Gradium S2S closed [${directionLabel}]`);
          }
          return;
        }

        closing = true;
        suppressAudio = true;
        inputAudioQueue.clear();
        lastEnqueuedAt = null;
        clearDrainRetryTimer();

        const activeWs = ws;
        if (activeWs && activeWs.readyState === WS_OPEN) {
          const eosWait = new Promise<void>((resolve) => {
            resolveEosDrain = resolve;
          });
          sendJson({ type: 'end_of_stream' });
          let eosTimeout: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              eosWait,
              new Promise<void>((resolve) => {
                eosTimeout = setTimeout(resolve, closeDrainTimeoutMs);
              }),
            ]);
          } finally {
            if (eosTimeout !== null) {
              clearTimeout(eosTimeout);
            }
          }
        }

        if (!suppressInterruptedSegmentText) {
          flushPartialTranscript('interrupted', true);
        } else {
          suppressInterruptedSegmentText = false;
          partialTranslationText = '';
          partialStartMs = undefined;
          partialStopMs = undefined;
        }
        segmentOpen = false;
        closed = true;
        serverReady = false;
        clearDrainRetryTimer();
        resolveEosDrain = null;
        ws = null;
        detachAndCloseSocket(activeWs);

        if (!fatalFailed) {
          emitHealth('ready', true, `Gradium S2S closed [${directionLabel}]`);
        }
      })();
      return closePromise;
    },
  };
}
