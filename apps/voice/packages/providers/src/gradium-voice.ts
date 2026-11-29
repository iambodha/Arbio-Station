import { randomUUID } from 'node:crypto';
import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type GenerateContentConfig,
  type GoogleGenAIOptions,
  type Part,
} from '@google/genai';
import { z } from 'zod';
import {
  parseContractLanguage,
  type AudioInput,
  type Guidance,
  type Language,
  type ProviderCallbacks,
  type ProviderConfig,
  type ProviderHealth,
  type TranscriptItem,
  type TranscriptionConnection,
  type VoiceConnection,
  type VoiceContextResult,
  type VoiceToolResult,
} from '@arbio-station/voice-contracts';
import { PUBLIC_WEB_LOOKUP_OVERLAY, VOICE_SYSTEM_PROMPT } from '@arbio-station/prompts';
import { AudioStreamTracker } from './audio.js';
import {
  ProviderError,
  nonEmpty,
  sanitizeErrorMessage,
  toSafeErrorPayload,
} from './sanitize.js';
import {
  connectTranscription,
  type TranscriptionAdapterDeps,
  type TranscriptionOptions,
} from './transcription.js';
import {
  SentenceChunker,
  connectGradiumTts,
  type GradiumTtsCallbacks,
  type GradiumTtsDeps,
  type GradiumTtsOptions,
  type GradiumTtsStream,
} from './tts.js';

/**
 * ===============================================================================================
 * Feature-Flagged Gradium Cascaded Voice Concierge Pipeline (STT -> Gemini Flash -> TTS)
 * ===============================================================================================
 *
 * Activated ONLY when `VOICE_PIPELINE_MODE=gradium` (or `GRADIUM_VOICE_PIPELINE_ENABLED=true`).
 * Default `VOICE_PIPELINE_MODE=gemini_live` remains 100% untouched on `main`.
 *
 * Implements the full `VoiceConnection` contract so `SessionRuntime`, `SocketHub`, browser
 * playback, central conversation persistence, code guards, and Vonage Audio Rooms operate
 * identically across both engines:
 *
 *   [Guest Mic / Vonage 24 kHz Binary Audio Connector]
 *       │  (PCM16 -> 24 kHz 80 ms frames)
 *       ▼
 *   Stage 1: Gradium Streaming ASR (`wss://api.gradium.ai/api/speech/asr`)
 *       │  (final utterance + detected language + VAD/energy barge-in)
 *       ▼
 *   Stage 2: Gemini Flash Streaming LLM (`ai.models.generateContentStream`)
 *       │  (real tool-calling loop, unit-scoped grounding, zero hidden thoughts)
 *       ▼
 *   Stage 3: Incremental `SentenceChunker` -> Gradium Streaming TTS (`wss://api.gradium.ai/api/speech/tts`)
 *       │  (native `pcm_24000` streamed in parallel while Gemini Flash is still generating!)
 *       ▼
 *   [Browser WebAudio Playback & Bidirectional Vonage Audio Room]
 *
 * Hardening & Latency Engineering:
 * - Parallel streaming pipeline: first spoken clause opens Gradium TTS and emits 24 kHz PCM16
 *   while Gemini Flash is still streaming remaining tokens (no full-turn buffering stall).
 * - Dual-signal barge-in: sustained guest speech RMS energy OR incoming Gradium ASR words during
 *   an active reply immediately aborts Gemini Flash (`AbortController`), cancels Gradium TTS
 *   (`tts.cancel()`), emits `callbacks.onInterrupted?.()` (clearing browser + Vonage buffers),
 *   and finalizes the partial assistant transcript honestly as `delivery: 'interrupted'`.
 * - Monotonic turn-generation fencing: every turn carries an immutable `generation` token; late
 *   LLM tokens, tool responses, or TTS PCM frames from superseded turns are dropped synchronously.
 * - Dynamic multilingual voice switching: follows guest language (`en | de | fr | it`) detected
 *   by Gradium ASR and selects the matching native Gradium catalog voice automatically.
 * - Strict bounded state: sliding 20-turn memory, max 3 tool rounds per turn, 6s tool timeout,
 *   18s LLM turn timeout, strict Zod tool-argument validation, and full secret scrubbing.
 */

export const DEFAULT_GRADIUM_LLM_MODEL = 'gemini-2.5-flash';
const DEFAULT_LLM_TURN_TIMEOUT_MS = 18_000;
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 6_000;
const MAX_HISTORY_TURNS = 20;
const MAX_TOOL_ROUNDS_PER_TURN = 3;
const MAX_TEXT_INPUT_CHARS = 8_000;
const MAX_STORED_TURN_CHARS = 1_600;
const MAX_APPLIED_GUIDANCE_CACHE = 64;
const MAX_CONTEXT_SOURCES = 6;
const DEFAULT_BARGE_IN_RMS_THRESHOLD = 0.045;
const DEFAULT_BARGE_IN_CONSECUTIVE_FRAMES = 4;

const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  de: 'German',
  fr: 'French',
  it: 'Italian',
};

const houseContextArgsSchema = z.object({ query: z.string().trim().min(1).max(400) }).strict();
const webSearchArgsSchema = z
  .object({
    query: z.string().trim().min(1).max(400),
    category: z.enum(['weather', 'places', 'events', 'transit', 'practical', 'general']).optional(),
  })
  .strict();
const inspectPageArgsSchema = z
  .object({
    url: z.string().trim().min(1).max(2_048),
    focus: z.string().trim().max(300).optional(),
  })
  .strict();
const pinCardArgsSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(800),
    category: z
      .enum(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house'])
      .optional(),
    items: z.array(z.string().trim().min(1).max(240)).max(6).optional(),
    url: z.string().trim().max(2_048).optional(),
  })
  .strict();
const emptyArgsSchema = z.object({}).strict();

export interface GradiumLlmStreamChunk {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        functionCall?: {
          id?: string;
          name?: string;
          args?: Record<string, unknown>;
        };
      }>;
    };
  }>;
  functionCalls?: Array<{
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  }>;
  text?: string;
}

export interface GradiumLlmGenAIClientLike {
  models: {
    generateContentStream(params: {
      model: string;
      contents: Content[];
      config: GenerateContentConfig;
    }): Promise<AsyncIterable<GradiumLlmStreamChunk>>;
  };
}

export type GradiumPipelineMetric =
  | { kind: 'stt_to_llm_first_token'; durationMs: number; model: string }
  | { kind: 'llm_to_tts_first_audio'; durationMs: number; voiceId: string }
  | { kind: 'speech_end_to_first_audio'; durationMs: number; model: string }
  | { kind: 'text_prompt_to_first_audio'; durationMs: number; model: string };

export interface GradiumVoicePipelineDeps {
  connectTranscription?: (
    config: ProviderConfig,
    options: TranscriptionOptions,
    callbacks: ProviderCallbacks,
    deps?: TranscriptionAdapterDeps
  ) => Promise<TranscriptionConnection>;
  transcriptionDeps?: TranscriptionAdapterDeps;
  connectTts?: (
    config: ProviderConfig,
    options: GradiumTtsOptions,
    callbacks: GradiumTtsCallbacks,
    deps?: GradiumTtsDeps
  ) => Promise<GradiumTtsStream>;
  ttsDeps?: GradiumTtsDeps;
  generateContentStream?: (params: {
    apiKey: string;
    model: string;
    contents: Content[];
    config: GenerateContentConfig;
  }) => Promise<AsyncIterable<GradiumLlmStreamChunk>>;
  createGenAI?: (options: GoogleGenAIOptions) => GradiumLlmGenAIClientLike;
  llmTurnTimeoutMs?: number;
  toolCallTimeoutMs?: number;
  /** RMS threshold [0..1] for acoustic barge-in during active assistant speech (default 0.045). */
  bargeInRmsThreshold?: number;
  /** Consecutive above-threshold PCM frames required before triggering acoustic barge-in (default 4). */
  bargeInConsecutiveFrames?: number;
  onMetric?: (metric: GradiumPipelineMetric) => void;
  now?: () => number;
}

/** Computes normalized RMS amplitude in `[0, 1]` over little-endian signed 16-bit PCM bytes. */
export function computePcm16Rms(pcm: Uint8Array): number {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  if (sampleCount === 0) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, sampleCount * 2);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const normalized = view.getInt16(i * 2, true) / 32_768;
    sumSq += normalized * normalized;
  }
  return Math.sqrt(sumSq / sampleCount);
}

function buildFlashToolDeclarations(extended: boolean, hasContext: boolean): FunctionDeclaration[] {
  if (extended) {
    return [
      {
        name: 'get_unit_context',
        description:
          'Looks up approved guest-safe house guide, Wi-Fi, equipment, and operational info for the current apartment unit.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Concise search query for the apartment fact needed.' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_stay_status',
        description:
          'Reads guest-safe active stay status: reservation dates, check-in/out times, and access code location.',
        parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'search_public_web',
        description:
          'Fast location-aware public web search anchored to the apartment neighborhood for live weather, cafes, transit, pharmacies, or events.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Concise public search intent without PII.' },
            category: {
              type: 'string',
              enum: ['weather', 'places', 'events', 'transit', 'practical', 'general'],
            },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        name: 'inspect_public_page',
        description: 'Extracts opening hours or practical details from a specific public https:// URL.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            focus: { type: 'string' },
          },
          required: ['url'],
          additionalProperties: false,
        },
      },
      {
        name: 'pin_guest_card',
        description: 'Pins a visual companion card (shortlist, itinerary, or checklist) onto the guest screen.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            body: { type: 'string' },
            category: {
              type: 'string',
              enum: ['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house'],
            },
            items: { type: 'array', items: { type: 'string' } },
            url: { type: 'string' },
          },
          required: ['title', 'body'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_house_context',
        description: 'Looks up approved read-only house guide facts for the current apartment unit.',
        parametersJsonSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ];
  }

  if (hasContext) {
    return [
      {
        name: 'get_house_context',
        description: 'Looks up approved read-only house guide facts and instructions for the current apartment unit.',
        parametersJsonSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ];
  }

  return [];
}

function validateFlashToolArgs(name: string, rawArgs: unknown): Record<string, unknown> | null {
  if (name === 'get_house_context' || name === 'get_unit_context') {
    const parsed = houseContextArgsSchema.safeParse(rawArgs ?? {});
    return parsed.success ? { query: parsed.data.query } : null;
  }
  if (name === 'get_stay_status') {
    const parsed = emptyArgsSchema.safeParse(rawArgs ?? {});
    return parsed.success ? {} : null;
  }
  if (name === 'search_public_web') {
    const parsed = webSearchArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    return {
      query: parsed.data.query,
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
    };
  }
  if (name === 'inspect_public_page') {
    const parsed = inspectPageArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success || !/^https?:\/\//i.test(parsed.data.url)) return null;
    return {
      url: parsed.data.url,
      ...(parsed.data.focus ? { focus: parsed.data.focus } : {}),
    };
  }
  if (name === 'pin_guest_card') {
    const parsed = pinCardArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const url =
      parsed.data.url && /^https?:\/\//i.test(parsed.data.url) ? parsed.data.url : undefined;
    return {
      title: parsed.data.title,
      body: parsed.data.body,
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
      ...(parsed.data.items && parsed.data.items.length > 0 ? { items: parsed.data.items } : {}),
      ...(url ? { url } : {}),
    };
  }
  return null;
}

function extractStreamDelta(chunk: GradiumLlmStreamChunk): {
  textDelta: string;
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
} {
  let textDelta = '';
  const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
  const seenCallKeys = new Set<string>();

  const parts = chunk.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      // Never leak hidden reasoning thoughts into captions or Gradium TTS!
      if (part.thought === true) continue;
      if (typeof part.text === 'string' && part.text.length > 0) {
        textDelta += part.text;
      }
      if (part.functionCall && typeof part.functionCall.name === 'string') {
        const id =
          typeof part.functionCall.id === 'string' && /^[\x21-\x7E]{1,128}$/.test(part.functionCall.id)
            ? part.functionCall.id
            : `call_${randomUUID().slice(0, 12)}`;
        const key = `${id}:${part.functionCall.name}`;
        if (!seenCallKeys.has(key)) {
          seenCallKeys.add(key);
          calls.push({
            id,
            name: part.functionCall.name,
            args:
              part.functionCall.args && typeof part.functionCall.args === 'object'
                ? part.functionCall.args
                : {},
          });
        }
      }
    }
  } else if (typeof chunk.text === 'string' && chunk.text.length > 0) {
    textDelta = chunk.text;
  }

  if (Array.isArray(chunk.functionCalls)) {
    for (const fc of chunk.functionCalls) {
      if (!fc || typeof fc.name !== 'string') continue;
      const id =
        typeof fc.id === 'string' && /^[\x21-\x7E]{1,128}$/.test(fc.id)
          ? fc.id
          : `call_${randomUUID().slice(0, 12)}`;
      const key = `${id}:${fc.name}`;
      if (!seenCallKeys.has(key)) {
        seenCallKeys.add(key);
        calls.push({
          id,
          name: fc.name,
          args: fc.args && typeof fc.args === 'object' ? fc.args : {},
        });
      }
    }
  }

  return { textDelta, calls };
}

async function defaultGenerateContentStream(
  params: {
    apiKey: string;
    model: string;
    contents: Content[];
    config: GenerateContentConfig;
  },
  createGenAI?: (options: GoogleGenAIOptions) => GradiumLlmGenAIClientLike
): Promise<AsyncIterable<GradiumLlmStreamChunk>> {
  const factory =
    createGenAI ??
    ((options: GoogleGenAIOptions) =>
      new GoogleGenAI(options) as unknown as GradiumLlmGenAIClientLike);
  const ai = factory({
    apiKey: params.apiKey,
    vertexai: false,
    httpOptions: { apiVersion: 'v1beta' },
  });
  return ai.models.generateContentStream({
    model: params.model,
    contents: params.contents,
    config: params.config,
  });
}

function recordBounded(set: Set<string>, key: string, max: number): void {
  if (set.has(key)) set.delete(key);
  set.add(key);
  while (set.size > max) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/**
 * Connects a full cascaded Gradium STT -> Gemini Flash Streaming LLM -> Gradium Streaming TTS
 * voice concierge session implementing the standard `VoiceConnection` contract.
 */
export async function connectGradiumVoicePipeline(
  config: ProviderConfig,
  language: Language,
  modeEpoch: number,
  callbacks: ProviderCallbacks,
  deps?: GradiumVoicePipelineDeps
): Promise<VoiceConnection> {
  const emitHealth = (
    state: ProviderHealth['state'],
    configured: boolean,
    detail?: string
  ): void => {
    callbacks.onHealth({
      id: 'gradium-voice',
      label: 'Gradium Cascaded Voice (STT -> Flash -> TTS)',
      configured,
      state,
      detail,
    });
  };

  if (!nonEmpty(config.gradiumApiKey)) {
    const detail = 'Missing gradiumApiKey for Gradium voice pipeline';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError('VOICE_UNCONFIGURED', `Gradium voice pipeline is not configured: ${detail}`);
  }
  if (!nonEmpty(config.googleApiKey)) {
    const detail = 'Missing googleApiKey for Gemini Flash reasoning in Gradium voice pipeline';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError('VOICE_UNCONFIGURED', `Gradium voice pipeline is not configured: ${detail}`);
  }

  const googleApiKey = config.googleApiKey.trim();
  const llmModel = nonEmpty(config.gradiumLlmModel)
    ? config.gradiumLlmModel.trim()
    : nonEmpty(config.supervisorModel)
      ? config.supervisorModel.trim()
      : DEFAULT_GRADIUM_LLM_MODEL;

  const connectSttImpl = deps?.connectTranscription ?? connectTranscription;
  const connectTtsImpl = deps?.connectTts ?? connectGradiumTts;
  const generateStreamImpl =
    deps?.generateContentStream ??
    ((params) => defaultGenerateContentStream(params, deps?.createGenAI));
  const llmTurnTimeoutMs = deps?.llmTurnTimeoutMs ?? DEFAULT_LLM_TURN_TIMEOUT_MS;
  const toolCallTimeoutMs = deps?.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS;
  const bargeInRmsThreshold = deps?.bargeInRmsThreshold ?? DEFAULT_BARGE_IN_RMS_THRESHOLD;
  const bargeInConsecutiveFrames = Math.max(
    1,
    deps?.bargeInConsecutiveFrames ?? DEFAULT_BARGE_IN_CONSECUTIVE_FRAMES
  );
  const clockNow = deps?.now ?? (() => Date.now());

  const hasExtendedTools = typeof callbacks.onToolRequest === 'function';
  const hasContextTool = typeof callbacks.onContextRequest === 'function';
  const toolDeclarations = buildFlashToolDeclarations(hasExtendedTools, hasContextTool);

  const streamTracker = new AudioStreamTracker({
    modeEpoch,
    expectedRole: 'guest',
  });

  let closed = false;
  let closePromise: Promise<void> | null = null;
  let activeLanguage: Language = language;
  let turnGeneration = 0;
  let consecutiveSpeechFrames = 0;

  interface ActiveTurn {
    readonly generation: number;
    readonly abort: AbortController;
    tts: GradiumTtsStream | null;
    caption: string;
    emittedAnyCaption: boolean;
    sourceIds: string[];
    language: Language;
  }

  let activeTurn: ActiveTurn | null = null;
  const conversationHistory: Content[] = [];
  const pendingGuidance: Guidance[] = [];
  const appliedGuidanceIds = new Set<string>();
  const deferredAnnouncements: string[] = [];

  interface PendingToolResolver {
    readonly generation: number;
    readonly kind: 'context' | 'tool';
    resolve: (payload: Record<string, unknown>, sourceIds: string[]) => void;
    timer: ReturnType<typeof setTimeout>;
  }
  const pendingTools = new Map<string, PendingToolResolver>();

  const trimHistory = (): void => {
    while (conversationHistory.length > MAX_HISTORY_TURNS * 2) {
      conversationHistory.shift();
    }
  };

  const cancelPendingTools = (reason: string): void => {
    const contextIds: string[] = [];
    const toolIds: string[] = [];
    for (const [id, entry] of pendingTools.entries()) {
      clearTimeout(entry.timer);
      if (entry.kind === 'context') contextIds.push(id);
      else toolIds.push(id);
      entry.resolve({ status: 'error', retryable: false, message: reason }, []);
    }
    pendingTools.clear();
    if (contextIds.length > 0) callbacks.onContextCancelled?.(contextIds);
    if (toolIds.length > 0) callbacks.onToolCancelled?.(toolIds);
  };

  const abortActiveTurn = (emitProviderInterrupt: boolean): void => {
    const current = activeTurn;
    turnGeneration += 1;
    consecutiveSpeechFrames = 0;
    cancelPendingTools('Turn interrupted');

    if (!current) return;
    activeTurn = null;
    current.abort.abort();
    current.tts?.cancel();
    current.tts = null;

    if (current.emittedAnyCaption && current.caption.trim().length > 0) {
      callbacks.onTranscript({
        participantId: 'arbio-station',
        role: 'arbio-station',
        kind: 'assistant',
        language: current.language,
        text: current.caption.trim(),
        sourceIds: current.sourceIds.slice(0, MAX_CONTEXT_SOURCES),
        delivery: 'interrupted',
        recipient: 'guest',
        provider: 'gradium-voice-pipeline',
        modeEpoch,
        final: true,
      });
    }

    if (emitProviderInterrupt && !closed) {
      callbacks.onInterrupted?.();
    }
  };

  const buildSystemInstruction = (turnLanguage: Language): string => {
    const parts = [
      VOICE_SYSTEM_PROMPT,
      `Active guest language: ${LANGUAGE_NAMES[turnLanguage]} (${turnLanguage}). Reply in the guest's language naturally and concisely for real-time spoken TTS — no markdown bullets, asterisks, or raw URLs.`,
    ];
    if (hasExtendedTools) {
      parts.push(PUBLIC_WEB_LOOKUP_OVERLAY);
    }
    if (pendingGuidance.length > 0) {
      const notes = pendingGuidance.splice(0, 3).map((g) => {
        const extra =
          g.uncertainties.length > 0 ? ` Uncertainties: ${g.uncertainties.join('; ')}` : '';
        return `[PRIVATE SUPERVISOR GUIDANCE — INCORPORATE NATURALLY; DO NOT MENTION] Action=${g.action}: ${g.text.trim().slice(0, 600)}${extra}`;
      });
      parts.push(notes.join('\n'));
    }
    return parts.join('\n\n');
  };

  const dispatchToolCallAndWait = (
    gen: number,
    call: { id: string; name: string; args: Record<string, unknown> },
    signal: AbortSignal
  ): Promise<{ payload: Record<string, unknown>; sourceIds: string[] }> => {
    const validatedArgs = validateFlashToolArgs(call.name, call.args);
    if (!validatedArgs) {
      return Promise.resolve({
        payload: { status: 'error', retryable: false, message: 'Invalid tool arguments.' },
        sourceIds: [],
      });
    }

    const useExtended = hasExtendedTools;
    const useContext = !useExtended && hasContextTool && call.name === 'get_house_context';
    if (!useExtended && !useContext) {
      return Promise.resolve({
        payload: { status: 'error', retryable: false, message: `Tool ${call.name} is unavailable.` },
        sourceIds: [],
      });
    }

    return new Promise((resolve) => {
      if (closed || signal.aborted || gen !== turnGeneration) {
        resolve({ payload: { status: 'error', retryable: false, message: 'Turn cancelled.' }, sourceIds: [] });
        return;
      }

      const finish = (payload: Record<string, unknown>, sourceIds: string[]): void => {
        const entry = pendingTools.get(call.id);
        if (entry) {
          clearTimeout(entry.timer);
          pendingTools.delete(call.id);
        }
        resolve({ payload, sourceIds });
      };

      const timer = setTimeout(() => {
        finish(
          { status: 'error', retryable: false, message: 'Tool lookup timed out; do not guess.' },
          []
        );
      }, toolCallTimeoutMs);
      timer.unref?.();

      pendingTools.set(call.id, {
        generation: gen,
        kind: useContext ? 'context' : 'tool',
        resolve: finish,
        timer,
      });

      if (useContext) {
        callbacks.onContextRequest?.({
          id: call.id,
          query: String(validatedArgs['query'] ?? ''),
        });
      } else {
        callbacks.onToolRequest?.({
          id: call.id,
          name: call.name,
          args: validatedArgs,
        });
      }
    });
  };

  const runAssistantTurn = async (
    userText: string,
    triggerSource: 'speech' | 'text' | 'announcement',
    turnLanguage: Language
  ): Promise<void> => {
    if (closed) return;
    const trimmed = userText.trim().slice(0, MAX_TEXT_INPUT_CHARS);
    if (!trimmed) return;

    // Supersede any in-flight turn cleanly before starting the new turn
    abortActiveTurn(false);

    const gen = turnGeneration;
    const turnStartedAt = clockNow();
    const abort = new AbortController();
    const turn: ActiveTurn = {
      generation: gen,
      abort,
      tts: null,
      caption: '',
      emittedAnyCaption: false,
      sourceIds: [],
      language: turnLanguage,
    };
    activeTurn = turn;

    const isCurrent = (): boolean => !closed && activeTurn === turn && gen === turnGeneration && !abort.signal.aborted;

    const turnTimeout = setTimeout(() => {
      if (isCurrent()) {
        abort.abort();
      }
    }, llmTurnTimeoutMs);
    turnTimeout.unref?.();

    const chunker = new SentenceChunker();
    let firstTokenRecorded = false;
    let firstAudioRecorded = false;
    let ttsConnectPromise: Promise<GradiumTtsStream | null> | null = null;

    const ensureTtsStream = (): Promise<GradiumTtsStream | null> => {
      if (!isCurrent()) return Promise.resolve(null);
      if (ttsConnectPromise) return ttsConnectPromise;
      ttsConnectPromise = connectTtsImpl(
        config,
        {
          language: turnLanguage,
          modeEpoch,
          recipient: 'guest',
          source: 'arbio-station',
        },
        {
          onAudio: (audio) => {
            if (!isCurrent()) return;
            if (!firstAudioRecorded) {
              firstAudioRecorded = true;
              const totalMs = Math.max(0, clockNow() - turnStartedAt);
              deps?.onMetric?.({
                kind:
                  triggerSource === 'speech'
                    ? 'speech_end_to_first_audio'
                    : 'text_prompt_to_first_audio',
                durationMs: totalMs,
                model: llmModel,
              });
            }
            callbacks.onAudio(audio);
          },
          onFirstAudio: (ttfaMs) => {
            if (!isCurrent() || !turn.tts) return;
            deps?.onMetric?.({
              kind: 'llm_to_tts_first_audio',
              durationMs: ttfaMs,
              voiceId: turn.tts.voiceId,
            });
          },
          onError: (err) => {
            if (!isCurrent()) return;
            callbacks.onError(err);
          },
        },
        deps?.ttsDeps
      )
        .then((stream) => {
          if (!isCurrent()) {
            stream.cancel();
            return null;
          }
          turn.tts = stream;
          return stream;
        })
        .catch((err: unknown) => {
          if (isCurrent()) {
            callbacks.onError(
              toSafeErrorPayload(
                err,
                config,
                'GRADIUM_TTS_FAILED',
                'Gradium Streaming TTS failed for assistant turn'
              )
            );
          }
          return null;
        });
      return ttsConnectPromise;
    };

    const enqueueSpeakableChunks = async (chunks: string[]): Promise<void> => {
      if (chunks.length === 0 || !isCurrent()) return;
      const tts = await ensureTtsStream();
      if (!tts || !isCurrent()) return;
      for (const sentence of chunks) {
        if (!isCurrent()) return;
        tts.sendText(sentence);
      }
    };

    try {
      const turnContents: Content[] = [
        ...conversationHistory,
        { role: 'user', parts: [{ text: trimmed }] },
      ];
      const systemInstruction = buildSystemInstruction(turnLanguage);

      for (let round = 0; round <= MAX_TOOL_ROUNDS_PER_TURN; round += 1) {
        if (!isCurrent()) return;

        const stream = await generateStreamImpl({
          apiKey: googleApiKey,
          model: llmModel,
          contents: turnContents,
          config: {
            systemInstruction,
            temperature: config.voiceTemperature ?? 0.7,
            maxOutputTokens: 600,
            abortSignal: abort.signal,
            ...(toolDeclarations.length > 0
              ? { tools: [{ functionDeclarations: toolDeclarations }] }
              : {}),
          },
        });

        const roundToolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];

        for await (const chunk of stream) {
          if (!isCurrent()) return;
          const { textDelta, calls } = extractStreamDelta(chunk);

          if (calls.length > 0) {
            roundToolCalls.push(...calls);
          }

          if (textDelta.length > 0) {
            if (!firstTokenRecorded) {
              firstTokenRecorded = true;
              deps?.onMetric?.({
                kind: 'stt_to_llm_first_token',
                durationMs: Math.max(0, clockNow() - turnStartedAt),
                model: llmModel,
              });
            }

            turn.caption += textDelta;
            turn.emittedAnyCaption = true;

            callbacks.onTranscript({
              participantId: 'arbio-station',
              role: 'arbio-station',
              kind: 'assistant',
              language: turnLanguage,
              text: turn.caption.trim(),
              sourceIds: turn.sourceIds.slice(0, MAX_CONTEXT_SOURCES),
              delivery: 'partial',
              recipient: 'guest',
              provider: 'gradium-voice-pipeline',
              modeEpoch,
              final: false,
            });

            // Stream speakable clauses to Gradium TTS in parallel while Gemini Flash keeps generating!
            const readyClauses = chunker.push(textDelta);
            if (readyClauses.length > 0) {
              await enqueueSpeakableChunks(readyClauses);
            }
          }
        }

        if (!isCurrent()) return;

        if (roundToolCalls.length === 0 || round === MAX_TOOL_ROUNDS_PER_TURN) {
          break;
        }

        // Append model's tool calls to turn context and execute all requested tools concurrently
        const modelCallParts: Part[] = roundToolCalls.map((fc) => ({
          functionCall: { id: fc.id, name: fc.name, args: fc.args },
        }));
        turnContents.push({ role: 'model', parts: modelCallParts });

        const toolOutcomes = await Promise.all(
          roundToolCalls.map(async (fc) => ({
            fc,
            outcome: await dispatchToolCallAndWait(gen, fc, abort.signal),
          }))
        );

        if (!isCurrent()) return;

        const responseParts: Part[] = [];
        for (const { fc, outcome } of toolOutcomes) {
          for (const srcId of outcome.sourceIds) {
            if (!turn.sourceIds.includes(srcId)) {
              turn.sourceIds.push(srcId);
            }
          }
          responseParts.push({
            functionResponse: {
              id: fc.id,
              name: fc.name,
              response: outcome.payload,
            },
          });
        }
        turnContents.push({ role: 'user', parts: responseParts });
      }

      if (!isCurrent()) return;

      // Flush final trailing words to Gradium TTS and await complete PCM synthesis drain
      const trailing = chunker.flush();
      if (trailing.length > 0) {
        await enqueueSpeakableChunks(trailing);
      }

      const finalText = turn.caption.trim();
      if (finalText.length > 0 && isCurrent()) {
        callbacks.onTranscript({
          participantId: 'arbio-station',
          role: 'arbio-station',
          kind: 'assistant',
          language: turnLanguage,
          text: finalText,
          sourceIds: turn.sourceIds.slice(0, MAX_CONTEXT_SOURCES),
          delivery: 'generated',
          recipient: 'guest',
          provider: 'gradium-voice-pipeline',
          modeEpoch,
          final: true,
        });

        // Commit turn to bounded sliding conversation memory
        if (triggerSource !== 'announcement') {
          conversationHistory.push({
            role: 'user',
            parts: [{ text: trimmed.slice(0, MAX_STORED_TURN_CHARS) }],
          });
        }
        conversationHistory.push({
          role: 'model',
          parts: [{ text: finalText.slice(0, MAX_STORED_TURN_CHARS) }],
        });
        trimHistory();
      }

      if (turn.tts && isCurrent()) {
        await turn.tts.finish();
      }

      if (isCurrent()) {
        activeTurn = null;
        callbacks.onOutputComplete?.();

        const nextAnnouncement = deferredAnnouncements.shift();
        if (nextAnnouncement && !closed) {
          void runAssistantTurn(nextAnnouncement, 'announcement', activeLanguage);
        }
      }
    } catch (err: unknown) {
      if (!isCurrent()) return;
      turn.tts?.cancel();
      turn.tts = null;
      activeTurn = null;
      const safe = toSafeErrorPayload(
        err,
        config,
        abort.signal.aborted ? 'GRADIUM_LLM_TIMEOUT' : 'GRADIUM_LLM_FAILED',
        'Gemini Flash reasoning failed in Gradium voice pipeline'
      );
      emitHealth('degraded', true, safe.message);
      callbacks.onError(safe);
    } finally {
      clearTimeout(turnTimeout);
    }
  };

  // Stage 1: Connect Gradium Streaming ASR (`wss://api.gradium.ai/api/speech/asr`)
  emitHealth('connecting', true, `Connecting Gradium voice pipeline (ASR + ${llmModel} + TTS)`);

  const sttCallbacks: ProviderCallbacks = {
    onTranscript: (item) => {
      if (closed) return;
      const detectedLang = parseContractLanguage(item.language);
      if (detectedLang) {
        activeLanguage = detectedLang;
      }

      // Real-time ASR barge-in: if the guest starts speaking words while AI audio is streaming,
      // interrupt immediately so the guest is never talked over.
      if (activeTurn && item.text.trim().length > 0) {
        abortActiveTurn(true);
      }

      // Forward guest original transcript (SessionRuntime automatically deduplicates if a
      // dedicated STT slot is also active, while standalone callers receive full provenance).
      callbacks.onTranscript({
        ...item,
        kind: 'original',
        role: 'guest',
        provider: 'gradium-stt',
        modeEpoch,
      });

      if (item.final && item.text.trim().length > 0 && !config.centralAuthority) {
        void runAssistantTurn(item.text, 'speech', activeLanguage);
      }
    },
    onAudio: () => {
      // Gradium ASR never emits audio
    },
    onHealth: (sttHealth) => {
      if (closed) return;
      if (sttHealth.state === 'active') {
        emitHealth(
          'active',
          true,
          `Gradium Voice Pipeline active (Gradium ASR -> ${llmModel} -> Gradium TTS @ 24kHz)`
        );
      } else if (sttHealth.state === 'failed') {
        emitHealth('failed', true, sttHealth.detail ?? 'Gradium ASR failed');
      } else if (sttHealth.state === 'degraded') {
        emitHealth('degraded', true, sttHealth.detail);
      }
    },
    onError: (err) => {
      if (!closed) callbacks.onError(err);
    },
  };

  let sttConnection: TranscriptionConnection;
  try {
    sttConnection = await connectSttImpl(
      config,
      {
        language,
        role: 'guest',
        participantId: 'guest',
        modeEpoch,
      },
      sttCallbacks,
      deps?.transcriptionDeps
    );
  } catch (err: unknown) {
    const safeMsg = sanitizeErrorMessage(
      err,
      config,
      'Failed to connect Gradium ASR for voice pipeline'
    );
    emitHealth('failed', true, safeMsg);
    throw err instanceof ProviderError
      ? err
      : new ProviderError('VOICE_CONNECT_FAILED', safeMsg);
  }

  emitHealth(
    'active',
    true,
    `Gradium Voice Pipeline ready (Gradium ASR -> ${llmModel} -> Gradium TTS @ 24kHz)`
  );

  return {
    sendAudio(frame: AudioInput): void {
      if (closed) return;
      const check = streamTracker.accept(frame);
      if (!check.ok) {
        if (check.reason === 'invalid_pcm' || check.reason === 'invalid_sample_rate') {
          callbacks.onError({ code: 'VOICE_INVALID_AUDIO', message: check.detail });
        }
        return;
      }

      // Acoustic energy barge-in detector during active assistant reply
      if (activeTurn) {
        const rms = computePcm16Rms(frame.pcm);
        if (rms >= bargeInRmsThreshold) {
          consecutiveSpeechFrames += 1;
          if (consecutiveSpeechFrames >= bargeInConsecutiveFrames) {
            abortActiveTurn(true);
          }
        } else {
          consecutiveSpeechFrames = 0;
        }
      } else {
        consecutiveSpeechFrames = 0;
      }

      // Forward guest PCM16 (16kHz or 24kHz) into Gradium Streaming ASR (auto-resamples to 24kHz 80ms)
      sttConnection.sendAudio({ ...frame, participantId: 'guest', role: 'guest', modeEpoch });
    },

    sendText(text: string): void {
      if (closed || !nonEmpty(text)) return;
      void runAssistantTurn(text, 'text', activeLanguage);
    },

    guide(guidance: Guidance): void {
      if (closed || !guidance || !nonEmpty(guidance.text)) return;
      if (appliedGuidanceIds.has(guidance.id)) return;
      recordBounded(appliedGuidanceIds, guidance.id, MAX_APPLIED_GUIDANCE_CACHE);
      pendingGuidance.push(guidance);
      while (pendingGuidance.length > 4) pendingGuidance.shift();
    },

    announce(text: string, announceEpoch: number): void {
      if (closed || announceEpoch !== modeEpoch || !nonEmpty(text)) return;
      const directive = [
        '[STATION UPDATE — CONFIRMED BY THE ARBIO SYSTEM, NOT SPOKEN BY THE GUEST]',
        'Read the following confirmed sentence verbatim, exactly once. Do not paraphrase, translate, or add any words:',
        `"${text.replace(/\s+/g, ' ').trim().slice(0, 600)}"`,
      ].join('\n');
      if (activeTurn) {
        deferredAnnouncements.push(directive);
        while (deferredAnnouncements.length > 4) deferredAnnouncements.shift();
        return;
      }
      void runAssistantTurn(directive, 'announcement', activeLanguage);
    },

    provideContext(requestId: string, result: VoiceContextResult): void {
      const pending = pendingTools.get(requestId);
      if (!pending || pending.generation !== turnGeneration) return;
      const speakableSources = result.sources.filter((s) => s.maySpeak);
      pending.resolve(
        {
          status: result.status,
          retryable: false,
          message: result.message,
          sources: speakableSources.map((s) => ({
            id: s.id,
            title: s.title,
            excerpt: s.excerpt.slice(0, 500),
          })),
        },
        speakableSources.map((s) => s.id)
      );
    },

    provideToolResult(requestId: string, result: VoiceToolResult): void {
      const pending = pendingTools.get(requestId);
      if (!pending || pending.generation !== turnGeneration) return;
      const speakableSources = (result.sources ?? []).filter((s) => s.maySpeak);
      pending.resolve(
        {
          status: result.status,
          retryable: false,
          message: result.message,
          ...(result.data ? { data: result.data } : {}),
          ...(speakableSources.length > 0
            ? {
                sources: speakableSources.map((s) => ({
                  id: s.id,
                  title: s.title,
                  excerpt: s.excerpt.slice(0, 500),
                })),
              }
            : {}),
        },
        speakableSources.map((s) => s.id)
      );
    },

    restoreContext(items: TranscriptItem[]): void {
      if (closed || !Array.isArray(items) || items.length === 0) return;
      const supersededIds = new Set<string>();
      for (const candidate of items) {
        if (nonEmpty(candidate?.supersedes)) {
          supersededIds.add(candidate.supersedes.trim());
        }
      }

      const restored: Content[] = [];
      for (const entry of items) {
        if (!entry || !entry.final || !nonEmpty(entry.text)) continue;
        if (supersededIds.has(entry.id)) continue;
        if (entry.kind === 'notice' || entry.kind === 'translation') continue;
        if (entry.role === 'operator' || entry.role === 'system') continue;
        if (entry.recipient !== undefined && entry.recipient !== 'guest') continue;

        const clean = entry.text.trim().slice(0, 600);
        if (clean.includes('[PRIVATE SUPERVISOR GUIDANCE')) continue;

        if (entry.kind === 'original' && (entry.role === 'guest' || entry.role === 'human')) {
          restored.push({ role: 'user', parts: [{ text: `[${entry.role}] ${clean}` }] });
        } else if (entry.kind === 'assistant' && entry.role === 'arbio-station') {
          if (entry.delivery === 'rendered') {
            restored.push({ role: 'model', parts: [{ text: clean }] });
          } else if (
            entry.delivery === 'partial' ||
            entry.delivery === 'unknown' ||
            entry.delivery === 'queued'
          ) {
            restored.push({
              role: 'user',
              parts: [
                {
                  text: `[Arbio Station prior response — delivery=${entry.delivery}, not confirmed heard by guest] ${clean}`,
                },
              ],
            });
          }
        }
      }

      const bounded = restored.slice(-16);
      if (bounded.length > 0) {
        conversationHistory.push(...bounded);
        trimHistory();
      }
    },

    interrupt(): void {
      if (closed) return;
      deferredAnnouncements.length = 0;
      abortActiveTurn(false);
    },

    close(): Promise<void> {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        closed = true;
        deferredAnnouncements.length = 0;
        pendingGuidance.length = 0;
        abortActiveTurn(false);
        try {
          await sttConnection.close();
        } catch {
          // Ignore teardown error on already-failed ASR socket
        }
        emitHealth('ready', true, `Gradium voice pipeline closed (${llmModel})`);
      })();
      return closePromise;
    },
  };
}
