import { z } from 'zod';
import {
  Behavior,
  EndSensitivity,
  FunctionResponseScheduling,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  ThinkingLevel,
  type GoogleGenAIOptions,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendClientContentParameters,
  type LiveSendRealtimeInputParameters,
  type LiveSendToolResponseParameters,
  type LiveServerMessage,
} from '@google/genai';
import type {
  AudioInput,
  Guidance,
  Language,
  ProviderCallbacks,
  ProviderConfig,
  ProviderHealth,
  SourceReference,
  TranscriptItem,
  VoiceConnection,
  VoiceContextResult,
  VoiceToolRequest,
  VoiceToolResult,
} from '@arbio-station/voice-protocol';
import { PUBLIC_WEB_LOOKUP_OVERLAY, VOICE_SYSTEM_PROMPT } from '@arbio-station/prompts';
import {
  AudioStreamTracker,
  BoundedQueue,
  base64ToPcm,
  normalizeOutputSampleRate,
  parsePcmSampleRateFromMimeType,
  pcmToBase64,
} from './audio.js';
import {
  ProviderError,
  nonEmpty,
  sanitizeErrorMessage,
  toSafeErrorPayload,
} from './sanitize.js';

const MAX_VOICE_QUEUE_FRAMES = 64;
const MAX_VOICE_QUEUE_BYTES = 512_000;
const MAX_VOICE_QUEUE_AGE_MS = 4_000;
const MAX_TEXT_LENGTH = 8_000;
const MAX_APPLIED_GUIDANCE_CACHE = 64;
const MAX_DEFERRED_GUIDANCE = 4;
const CLOSE_TIMEOUT_MS = 1_500;
/** Opaque Gemini Live session-resumption handles are short; anything larger is ignored. */
const MAX_RESUMPTION_HANDLE_LENGTH = 4_096;
/** Transparent resumes per connection before falling back to a full reconnect (core restoreContext). */
const MAX_RESUMPTIONS = 8;

export const DEFAULT_GEMINI_VOICE_NAME = 'Puck';
export const DEFAULT_GEMINI_VOICE_TEMPERATURE = 1.0;
export const CONTEXT_LOOKUP_TOOL_NAME = 'get_house_context';
/** Apartment and stay tools, always declared when the application services tool calls. */
export const STAY_TOOL_NAMES = [
  'get_unit_context',
  'get_stay_status',
  'get_ticket_status',
  'propose_ticket',
  'answer_ticket_proposal',
] as const;
/** Public-web concierge tools, declared only when web search (Tavily) is configured. */
export const WEB_TOOL_NAMES = ['search_public_web', 'inspect_public_page', 'pin_guest_card'] as const;
export const VOICE_TOOL_NAMES = [...STAY_TOOL_NAMES, ...WEB_TOOL_NAMES] as const;
export type VoiceToolName = (typeof VOICE_TOOL_NAMES)[number];

/** Categories `propose_ticket` accepts (the API's core categories). */
export const TICKET_CATEGORIES = [
  'heating_hot_water', 'water', 'power', 'access', 'cleaning', 'equipment', 'internet', 'safety', 'pests',
  'mould_damp', 'noise', 'stay_change', 'parking', 'item_request', 'other',
] as const;
/** Stay requests `propose_ticket` can carry; each becomes an API intent once the guest says yes. */
export const TICKET_REQUESTS = [
  'late_checkout', 'early_checkin', 'extension', 'relocation', 'hotel', 'compensation', 'backup_access',
] as const;

const toolSetFor = (includeWebTools: boolean): ReadonlySet<string> =>
  new Set<string>([...STAY_TOOL_NAMES, ...(includeWebTools ? WEB_TOOL_NAMES : []), CONTEXT_LOOKUP_TOOL_NAME]);

export const MAX_TOOL_DATA_DEPTH = 5;
export const MAX_TOOL_DATA_KEYS = 30;
export const MAX_TOOL_DATA_ARRAY_ITEMS = 20;
export const MAX_TOOL_DATA_STRING_LENGTH = 600;

export const MAX_TOOL_CALL_ID_LENGTH = 128;
export const MAX_CALLS_PER_TOOL_MESSAGE = 4;
export const MAX_TOOL_CALLS_PER_WIRE_MESSAGE = 64;
export const MAX_CANCELLATION_IDS_PER_MESSAGE = 32;
export const MAX_CONCURRENT_CONTEXT_REQUESTS = 4;
export const MAX_CONTEXT_QUERIES_PER_SESSION = 32;
export const MAX_SEEN_TOOL_CALL_IDS = 256;
export const MAX_CANCELLED_TOOL_CALL_IDS = 256;
export const MAX_CONTEXT_QUERY_LENGTH = 400;
export const MAX_CONTEXT_SOURCES = 6;
export const MAX_CONTEXT_TITLE_LENGTH = 160;
export const MAX_CONTEXT_EXCERPT_LENGTH = 500;
export const MAX_CONTEXT_MESSAGE_LENGTH = 320;

const LANGUAGE_LABELS: Record<Language, string> = {
  en: 'English',
  de: 'German',
  fr: 'French',
  it: 'Italian',
};

const toolCallIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TOOL_CALL_ID_LENGTH)
  .regex(/^[\x21-\x7E]+$/, {
    message: 'Tool call ID must be non-space printable ASCII',
  });

const providerFunctionCallSchema = z.object({
  id: toolCallIdSchema,
  name: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[\x21-\x7E]+$/),
  args: z.unknown().optional(),
});

const houseContextArgsSchema = z
  .object({
    query: z.string(),
  })
  .strict();

const webSearchArgsSchema = z
  .object({
    query: z.string(),
    category: z
      .enum(['weather', 'places', 'events', 'transit', 'practical', 'general'])
      .optional(),
  })
  .strict();

const inspectPageArgsSchema = z
  .object({
    url: z.string().min(1).max(2_048),
    focus: z.string().max(300).optional(),
  })
  .strict();

const pinGuestCardArgsSchema = z
  .object({
    title: z.string().min(1).max(160),
    body: z.string().min(1).max(800),
    category: z
      .enum(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house'])
      .optional(),
    items: z.array(z.string().min(1).max(240)).max(6).optional(),
    url: z.string().max(2_048).optional(),
  })
  .strict();

const emptyToolArgsSchema = z.object({}).strict();

const proposeTicketArgsSchema = z
  .object({
    summary: z.string().min(1).max(600),
    guestSummary: z.string().max(600).optional(),
    category: z.enum(TICKET_CATEGORIES),
    details: z.string().max(2_000).optional(),
    urgent: z.boolean().optional(),
    request: z.enum(TICKET_REQUESTS).optional(),
    requestedTime: z.string().max(5).optional(),
    requestedDate: z.string().max(10).optional(),
    selfHelpTried: z.array(z.string().min(1).max(300)).max(10).optional(),
  })
  .strict();

const answerTicketProposalArgsSchema = z
  .object({
    confirm: z.boolean(),
    proposalId: z.string().min(1).max(120).optional(),
  })
  .strict();

const sourceReferenceBoundarySchema = z.object({
  id: z.string().trim().min(1).max(240),
  title: z.string().trim().min(1).max(300),
  page: z.number().int().positive().max(10_000).optional(),
  unitId: z.string().trim().min(1).max(240),
  version: z.string().trim().min(1).max(160),
  excerpt: z.string().max(8_000),
  kind: z.enum(['house', 'history', 'web']),
  maySpeak: z.boolean(),
  mayDisplay: z.boolean(),
  url: z.string().max(2_048).optional(),
  publishedAt: z.string().max(80).optional(),
});

const voiceContextResultBoundarySchema = z
  .object({
    status: z.enum(['ok', 'not_found', 'error']),
    retryable: z.literal(false),
    message: z.string().max(4_000),
    sources: z.array(sourceReferenceBoundarySchema).max(50),
  })
  .strict();

const voiceToolResultBoundarySchema = z
  .object({
    status: z.enum(['ok', 'not_found', 'error']),
    retryable: z.literal(false),
    message: z.string().max(4_000),
    data: z.record(z.string().max(120), z.unknown()).optional(),
    sources: z.array(sourceReferenceBoundarySchema).max(50).optional(),
    cards: z.array(z.unknown()).max(10).optional(),
  })
  .strict();

export interface GeminiLiveSessionLike {
  sendRealtimeInput(params: LiveSendRealtimeInputParameters): void;
  sendClientContent(params: LiveSendClientContentParameters): void;
  sendToolResponse?(params: LiveSendToolResponseParameters): void;
  close(): void;
}

export interface VoiceGenAIClientLike {
  live: {
    connect(params: {
      model: string;
      config: LiveConnectConfig;
      callbacks: LiveCallbacks;
    }): Promise<unknown>;
  };
}

/**
 * Result of the direct `VoiceAdapterDeps.lookupContext` hook used in tests. Production code uses
 * `ProviderCallbacks.onContextRequest` and `VoiceConnection.provideContext`.
 */
export interface VoiceContextLookupResult {
  facts: Array<{
    id: string;
    title: string;
    page?: number;
    excerpt: string;
  }>;
  note?: string;
}

export type VoiceTimingMetric =
  | { kind: 'connection_setup'; durationMs: number; model: string }
  | { kind: 'speech_end_to_first_audio'; durationMs: number; model: string }
  | { kind: 'text_prompt_to_first_audio'; durationMs: number; model: string };

export type VoiceProviderConfig = ProviderConfig;

export interface VoiceAdapterDeps {
  connectLiveSession?: (params: {
    apiKey: string;
    model: string;
    apiVersion?: 'v1alpha' | 'v1beta';
    config: LiveConnectConfig;
    callbacks: LiveCallbacks;
  }) => Promise<GeminiLiveSessionLike>;
  createGenAI?: (options: GoogleGenAIOptions) => VoiceGenAIClientLike;
  voiceName?: string;
  temperature?: number;
  /** Direct lookup hook for tests. Ignored whenever `callbacks.onContextRequest` is supplied. */
  lookupContext?: (query: string) => Promise<VoiceContextLookupResult>;
  onTimingMetric?: (metric: VoiceTimingMetric) => void;
  now?: () => number;
}

async function defaultConnectLiveSession(
  params: {
    apiKey: string;
    model: string;
    apiVersion?: 'v1alpha' | 'v1beta';
    config: LiveConnectConfig;
    callbacks: LiveCallbacks;
  },
  createGenAI?: (options: GoogleGenAIOptions) => VoiceGenAIClientLike
): Promise<GeminiLiveSessionLike> {
  const clientFactory =
    createGenAI ??
    ((options: GoogleGenAIOptions) =>
      new GoogleGenAI(options) as unknown as VoiceGenAIClientLike);
  const ai = clientFactory({
    apiKey: params.apiKey,
    vertexai: false,
    httpOptions: { apiVersion: params.apiVersion ?? 'v1beta' },
  });
  const session = await ai.live.connect({
    model: params.model,
    config: params.config,
    callbacks: params.callbacks,
  });
  return session as unknown as GeminiLiveSessionLike;
}

type NormalizedInteractionStatus = 'IN_PROGRESS' | 'IDLE';

function normalizeInteractionStatus(raw: unknown): NormalizedInteractionStatus | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'IN_PROGRESS') {
    return 'IN_PROGRESS';
  }
  // `@google/genai` marks REQUIRES_ACTION deprecated in favor of IDLE (all background reasoning complete).
  if (upper === 'IDLE' || upper === 'REQUIRES_ACTION') {
    return 'IDLE';
  }
  return undefined;
}

/**
 * Extracts `interactionStatus` from either `msg.serverContent` (typed on `@google/genai`
 * `LiveServerContent` and observed on the wire) or the message root (shown in Google docs/examples
 * for tool events), handling camelCase and snake_case safely.
 */
function extractInteractionStatus(msg: LiveServerMessage): NormalizedInteractionStatus | undefined {
  const fromContent = normalizeInteractionStatus(msg.serverContent?.interactionStatus);
  if (fromContent) return fromContent;
  const rawContent = msg.serverContent as unknown as Record<string, unknown> | undefined;
  const fromRawContent = normalizeInteractionStatus(rawContent?.['interaction_status']);
  if (fromRawContent) return fromRawContent;
  const rawRoot = msg as unknown as Record<string, unknown>;
  return (
    normalizeInteractionStatus(rawRoot['interactionStatus']) ??
    normalizeInteractionStatus(rawRoot['interaction_status'])
  );
}

function cleanBoundedText(raw: string, maxLength: number): string {
  return raw
    .slice(0, maxLength * 4 + 256)
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeContextQuery(rawQuery: string): string | null {
  const cleaned = cleanBoundedText(rawQuery, MAX_CONTEXT_QUERY_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

function validateAndCleanToolArgs(
  toolName: string,
  rawArgs: unknown
): Record<string, unknown> | null {
  if (
    toolName === CONTEXT_LOOKUP_TOOL_NAME ||
    toolName === 'get_unit_context'
  ) {
    const parsed = houseContextArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const query = normalizeContextQuery(parsed.data.query);
    if (!query) return null;
    return { query };
  }

  if (toolName === 'search_public_web') {
    const parsed = webSearchArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const query = normalizeContextQuery(parsed.data.query);
    if (!query) return null;
    return {
      query,
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
    };
  }

  if (toolName === 'inspect_public_page') {
    const parsed = inspectPageArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const url = cleanBoundedText(parsed.data.url, 2_048);
    if (!url || !/^https?:\/\//i.test(url)) return null;
    const focus = parsed.data.focus ? cleanBoundedText(parsed.data.focus, 260) : undefined;
    return {
      url,
      ...(focus ? { focus } : {}),
    };
  }

  if (toolName === 'pin_guest_card') {
    const parsed = pinGuestCardArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const title = cleanBoundedText(parsed.data.title, 140);
    const body = cleanBoundedText(parsed.data.body, 700);
    if (!title || !body) return null;
    const items = parsed.data.items
      ?.map((item) => cleanBoundedText(item, 220))
      .filter((item) => item.length > 0)
      .slice(0, 6);
    const url =
      parsed.data.url && /^https?:\/\//i.test(parsed.data.url.trim())
        ? cleanBoundedText(parsed.data.url, 2_048)
        : undefined;
    return {
      title,
      body,
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
      ...(items && items.length > 0 ? { items } : {}),
      ...(url ? { url } : {}),
    };
  }

  if (toolName === 'get_stay_status' || toolName === 'get_ticket_status') {
    const parsed = emptyToolArgsSchema.safeParse(rawArgs ?? {});
    return parsed.success ? {} : null;
  }

  if (toolName === 'propose_ticket') {
    const parsed = proposeTicketArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const summary = cleanBoundedText(parsed.data.summary, 500);
    if (!summary) return null;
    const details = parsed.data.details ? cleanBoundedText(parsed.data.details, 1_500) : '';
    const guestSummary = parsed.data.guestSummary ? cleanBoundedText(parsed.data.guestSummary, 500) : '';
    const steps = (parsed.data.selfHelpTried ?? [])
      .map((step) => cleanBoundedText(step, 300))
      .filter((step) => step.length > 0)
      .slice(0, 10);
    const time = parsed.data.requestedTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.data.requestedTime) ? parsed.data.requestedTime : undefined;
    const date = parsed.data.requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.data.requestedDate) ? parsed.data.requestedDate : undefined;
    return {
      summary,
      category: parsed.data.category,
      ...(guestSummary ? { guestSummary } : {}),
      ...(details ? { details } : {}),
      ...(parsed.data.urgent !== undefined ? { urgent: parsed.data.urgent } : {}),
      ...(parsed.data.request ? { request: parsed.data.request } : {}),
      ...(time ? { requestedTime: time } : {}),
      ...(date ? { requestedDate: date } : {}),
      ...(steps.length > 0 ? { selfHelpTried: steps } : {}),
    };
  }

  if (toolName === 'answer_ticket_proposal') {
    const parsed = answerTicketProposalArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return null;
    const proposalId = parsed.data.proposalId ? cleanBoundedText(parsed.data.proposalId, 120) : undefined;
    return { confirm: parsed.data.confirm, ...(proposalId ? { proposalId } : {}) };
  }

  return null;
}

function sanitizeToolValue(
  value: unknown,
  config: VoiceProviderConfig,
  depth: number
): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    let bounded = cleanBoundedText(value, MAX_TOOL_DATA_STRING_LENGTH);
    if (nonEmpty(config.systemOneApiKey) && config.systemOneApiKey.trim().length >= 4) {
      bounded = bounded.split(config.systemOneApiKey.trim()).join('[REDACTED]');
    }
    return bounded
      ? sanitizeErrorMessage(bounded, config, '').slice(0, MAX_TOOL_DATA_STRING_LENGTH)
      : '';
  }
  if (depth >= MAX_TOOL_DATA_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value.slice(0, MAX_TOOL_DATA_ARRAY_ITEMS)) {
      const cleaned = sanitizeToolValue(item, config, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_TOOL_DATA_KEYS) break;
      const key = cleanBoundedText(rawKey, 80);
      if (!key) continue;
      const cleaned = sanitizeToolValue(rawVal, config, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
        count += 1;
      }
    }
    return out;
  }
  return undefined;
}

function sanitizeToolDataRecord(
  data: Record<string, unknown>,
  config: VoiceProviderConfig
): Record<string, unknown> {
  const cleaned = sanitizeToolValue(data, config, 0);
  if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)) {
    return cleaned as Record<string, unknown>;
  }
  return {};
}

function buildExtendedToolDeclarations(includeWebTools: boolean) {
  const stayTools = [
    {
      name: 'get_unit_context',
      description:
        "Looks up the guest's apartment information from Arbio: guide entries, house rules, check-in steps, amenities and, only when the guest asked for it, the Wi-Fi. Never returns door, key-box or backup codes.",
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Concise search query for the specific apartment fact or instruction needed.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'get_stay_status',
      description:
        "Reads the guest's own stay: check-in and check-out dates and times in the apartment's local time, nights, number of guests and whether they are in house. No codes.",
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'get_ticket_status',
      description:
        "Reads the guest's issues Arbio already has, with their real ticket numbers and where each one stands.",
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'propose_ticket',
      description:
        'Prepares a report for the Arbio team and shows it to the guest for confirmation. It sends nothing. Use it only for a real problem in the apartment or a concrete request the team must handle, never for questions, chatter or local tips. Afterwards ask the guest once whether to send it to the Arbio team.',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          summary: {
            type: 'string',
            description: 'One or two plain English sentences for the team: what is wrong or what the guest wants. No codes.',
          },
          guestSummary: {
            type: 'string',
            description: 'The same summary in the guest\'s language; it is shown on their screen.',
          },
          category: {
            type: 'string',
            enum: [...TICKET_CATEGORIES],
            description: 'Closest category of the problem or request.',
          },
          details: {
            type: 'string',
            description: 'Useful facts the guest gave: where, since when, error shown, who is affected.',
          },
          urgent: {
            type: 'boolean',
            description: 'True only for safety risks, no access to the apartment, no heating in winter, water leaking, or vulnerable guests affected.',
          },
          request: {
            type: 'string',
            enum: [...TICKET_REQUESTS],
            description: 'Only when the guest explicitly asked for one of these.',
          },
          requestedTime: { type: 'string', description: 'Requested time HH:MM, for late check-out or early check-in.' },
          requestedDate: { type: 'string', description: 'Requested date YYYY-MM-DD, for an extension.' },
          selfHelpTried: {
            type: 'array',
            description: 'What the guest already tried.',
            items: { type: 'string' },
          },
        },
        required: ['summary', 'category'],
        additionalProperties: false,
      },
    },
    {
      name: 'answer_ticket_proposal',
      description:
        'Records the guest\'s spoken answer to "Shall I send this to the Arbio team?". Call it only after the guest clearly said yes (confirm true) or no (confirm false) to the proposal shown on their screen.',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', description: 'True when the guest said yes, false when they said no.' },
          proposalId: { type: 'string', description: 'The proposal id from propose_ticket, when known.' },
        },
        required: ['confirm'],
        additionalProperties: false,
      },
    },
  ];
  const webTools = [
    {
      name: 'search_public_web',
      description:
        'Fast location-aware web search anchored to the apartment area. Use for live weather, things to do nearby, cafés and restaurants, Sunday-open shops, pharmacies, events or public transit.',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Concise public search intent (e.g. "weather today", "cozy brunch cafe", "open pharmacy"). Never include personal data, booking ids or codes.',
          },
          category: {
            type: 'string',
            enum: ['weather', 'places', 'events', 'transit', 'practical', 'general'],
            description: 'Optional intent category to tune recency and the screen card layout.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'inspect_public_page',
      description:
        'Extracts live details (opening hours, menu, prices, instructions) from a specific public URL returned by search_public_web.',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Exact public https:// URL from a prior search result.' },
          focus: { type: 'string', description: 'Optional focus topic (e.g. "vegan menu and Sunday hours").' },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
    {
      name: 'pin_guest_card',
      description:
        'Pins a helpful card (mini-itinerary, local shortlist, transit steps, check-out checklist) on the guest screen so you do not read long lists aloud.',
      behavior: Behavior.NON_BLOCKING,
      parametersJsonSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short card headline (max 120 chars).' },
          body: { type: 'string', description: 'Concise summary text for the card.' },
          category: {
            type: 'string',
            enum: ['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house'],
            description: 'Visual card category.',
          },
          items: { type: 'array', description: 'Optional 2–6 short lines.', items: { type: 'string' } },
          url: { type: 'string', description: 'Optional public https:// link for the card.' },
        },
        required: ['title', 'body'],
        additionalProperties: false,
      },
    },
  ];
  return includeWebTools ? [...stayTools, ...webTools] : stayTools;
}

function mapLanguageCode(code: string | undefined, fallback: Language): Language {
  if (!code) return fallback;
  const prefix = code.trim().toLowerCase().slice(0, 2);
  if (prefix === 'en' || prefix === 'de' || prefix === 'fr' || prefix === 'it') {
    return prefix;
  }
  return fallback;
}

function joinTranscriptFragments(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;
  if (/\s$/.test(existing) || /^\s/.test(incoming) || /^[.,!?;:)]/.test(incoming)) {
    return `${existing}${incoming}`;
  }
  return `${existing} ${incoming}`;
}

function formatGuidanceDirective(guidance: Guidance): string {
  const lines = [
    '[PRIVATE SUPERVISOR GUIDANCE — INCORPORATE NATURALLY IN GUEST LANGUAGE; DO NOT MENTION INTERNAL GUIDANCE]',
    `Action: ${guidance.action}`,
    `Guidance: ${guidance.text.trim().slice(0, 600)}`,
  ];
  if (guidance.uncertainties.length > 0) {
    lines.push(
      `Uncertainties to preserve honestly: ${guidance.uncertainties
        .slice(0, 4)
        .map((u) => u.trim().slice(0, 160))
        .join('; ')}`
    );
  }
  if (guidance.sourceIds.length > 0) {
    lines.push(`Verified source IDs: ${guidance.sourceIds.slice(0, 6).join(', ')}`);
  }
  return lines.join('\n');
}

function normalizeGuidanceTextKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function buildGuidanceSignature(guidance: Guidance): string {
  const normalizedText = normalizeGuidanceTextKey(guidance.text);
  const sortedSources = [...new Set(guidance.sourceIds)].sort().join(',');
  return `${guidance.action}|${normalizedText}|${sortedSources}`;
}

function recordBoundedKey(set: Set<string>, key: string, maxEntries: number): void {
  if (set.has(key)) {
    set.delete(key);
  }
  set.add(key);
  while (set.size > maxEntries) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/**
 * Connects a native multilingual speech-to-speech Gemini Live session for Arbio Station.
 * Emits assistant audio (`source: 'arbio-station'`, `recipient: 'guest'`) and observable
 * assistant transcripts (`role: 'arbio-station'`, `kind: 'assistant'`), never exposing
 * hidden model thoughts (`part.thought === true`) or duplicating guest originals.
 */
export async function connectVoice(
  config: VoiceProviderConfig,
  language: Language,
  modeEpoch: number,
  callbacks: ProviderCallbacks,
  deps?: VoiceAdapterDeps
): Promise<VoiceConnection> {
  const emitHealth = (
    state: ProviderHealth['state'],
    configured: boolean,
    detail?: string
  ): void => {
    callbacks.onHealth({
      id: 'gemini-voice',
      label: 'Gemini Live Voice',
      configured,
      state,
      detail,
    });
  };

  if (!nonEmpty(config.googleApiKey) || !nonEmpty(config.liveModel)) {
    const detail = 'Missing googleApiKey or liveModel';
    emitHealth('unconfigured', false, detail);
    throw new ProviderError(
      'VOICE_UNCONFIGURED',
      `Gemini Live voice is not configured: ${detail}`
    );
  }

  const apiKey = config.googleApiKey.trim();
  const model = config.liveModel.trim();
  const isExtendedThinkingModel = /extended-thinking/i.test(model);
  const apiVersion: 'v1alpha' | 'v1beta' =
    config.liveApiVersion === 'v1alpha' || config.liveApiVersion === 'v1beta'
      ? config.liveApiVersion
      : isExtendedThinkingModel
        ? 'v1alpha'
        : 'v1beta';
  const nowFn = deps?.now ?? (() => Date.now());
  const rawVoiceName = nonEmpty(config.voiceName)
    ? config.voiceName.trim()
    : nonEmpty(deps?.voiceName)
      ? deps.voiceName.trim()
      : DEFAULT_GEMINI_VOICE_NAME;
  const voiceName = /^[A-Za-z0-9_-]{1,64}$/.test(rawVoiceName)
    ? rawVoiceName
    : DEFAULT_GEMINI_VOICE_NAME;
  const candidateTemperature =
    typeof config.voiceTemperature === 'number'
      ? config.voiceTemperature
      : deps?.temperature;
  const temperature =
    typeof candidateTemperature === 'number' &&
    Number.isFinite(candidateTemperature) &&
    candidateTemperature >= 0 &&
    candidateTemperature <= 2
      ? candidateTemperature
      : DEFAULT_GEMINI_VOICE_TEMPERATURE;
  const connectStartedAt = nowFn();
  const connectImpl =
    deps?.connectLiveSession ??
    ((params) => defaultConnectLiveSession(params, deps?.createGenAI));

  const streamTracker = new AudioStreamTracker({
    modeEpoch,
    expectedRole: 'guest',
  });

  type OutboundItem =
    | { kind: 'audio'; payload: LiveSendRealtimeInputParameters; bytes: number }
    | { kind: 'client'; payload: LiveSendClientContentParameters; bytes: number };

  interface PendingContextLookup {
    id: string;
    query: string;
    generation: number;
  }

  interface PendingToolCall {
    id: string;
    name: string;
    generation: number;
  }

  const hasExtendedToolCallback = typeof callbacks.onToolRequest === 'function';
  /** Concierge web tools need a configured web search provider; otherwise they are not declared. */
  const includeWebTools = nonEmpty(config.tavilyApiKey);
  const declaredToolSet = toolSetFor(includeWebTools);
  const hasCanonicalContextCallback = typeof callbacks.onContextRequest === 'function';
  const directLookupImpl = !hasCanonicalContextCallback && !hasExtendedToolCallback ? deps?.lookupContext : undefined;
  const hasContextLookupTool =
    hasCanonicalContextCallback || typeof directLookupImpl === 'function';

  let session: GeminiLiveSessionLike | null = null;
  let ready = false;
  let closed = false;
  /** Latest resumable Gemini Live session handle (from sessionResumptionUpdate). */
  let resumptionHandle: string | null = null;
  let resuming = false;
  let resumptions = 0;
  let liveGeneration = 0;
  // Assigned below, once the socket factory exists; referenced from the message handler.
  let resumeSession: (reason: 'go_away' | 'closed') => Promise<boolean> = async () => false;
  let closePromise: Promise<void> | null = null;

  let modelTurnActive = false;
  let extendedInteractionInProgress = false;
  let explicitInProgressObserved = false;
  let turnObservedOutputInInteraction = false;
  let turnFirstAudioObserved = false;
  let suppressCurrentTurnAudio = false;
  let suppressionHealthReported = false;

  let pendingSpeechEndAt: number | null = null;
  let pendingTextPromptAt: number | null = null;
  let completedAssistantTurnsSinceGuestInput = 0;

  const appliedGuidanceIds = new Set<string>();
  const appliedGuidanceSignatures = new Set<string>();
  const appliedGuidanceTextKeys = new Set<string>();
  const deferredGuidanceQueue: Guidance[] = [];

  const pendingContextRequests = new Map<string, PendingContextLookup>();
  const pendingToolRequests = new Map<string, PendingToolCall>();
  const seenToolCallIds = new Set<string>();
  const unsettledDispatchedIds = new Set<string>();
  const unsettledToolIds = new Set<string>();
  const cancelledToolCallIds = new Set<string>();
  let totalContextQueriesAccepted = 0;
  let toolGeneration = 0;

  let turnTranscriptBuffer = '';
  let turnUsedOutputTranscription = false;
  let turnLanguage: Language = language;
  let inputTranscriptBuffer = '';
  let inputLanguage: Language = language;
  let lastGuestParticipantId = 'guest';
  let activeGuidanceSourceIds: string[] = [];
  let activeToolSourceIds: string[] = [];
  let toolSourcesAwaitNextTurn = false;
  let toolSourcesStampedOnTranscript = false;

  const isInteractionBusy = (): boolean =>
    modelTurnActive || extendedInteractionInProgress || explicitInProgressObserved;

  const currentAssistantSourceIds = (): string[] => {
    const merged = new Set<string>([
      ...activeGuidanceSourceIds,
      ...(toolSourcesAwaitNextTurn ? [] : activeToolSourceIds),
    ]);
    return [...merged].slice(0, MAX_CONTEXT_SOURCES);
  };

  const clearTurnSuppression = (restoreActiveHealth = false): void => {
    const hadReportedDegraded = suppressionHealthReported;
    suppressCurrentTurnAudio = false;
    suppressionHealthReported = false;
    if (restoreActiveHealth && hadReportedDegraded && ready && !closed) {
      emitHealth('active', true, `Gemini Live active (${model})`);
    }
  };

  const outboundQueue = new BoundedQueue<OutboundItem>({
    maxItems: MAX_VOICE_QUEUE_FRAMES,
    maxBytes: MAX_VOICE_QUEUE_BYTES,
    maxAgeMs: MAX_VOICE_QUEUE_AGE_MS,
    now: deps?.now,
    byteLengthOf: (item) => item.bytes,
    onDrop: ({ reason, droppedCount }) => {
      if (closed) return;
      emitHealth(
        'degraded',
        true,
        `Voice input queue dropped ${droppedCount} frame(s) due to ${reason}`
      );
      callbacks.onError({
        code: 'VOICE_QUEUE_OVERFLOW',
        message: `Dropped ${droppedCount} queued voice item(s) (${reason})`,
      });
    },
  });

  const flushTurnTranscript = (
    delivery: 'generated' | 'partial' | 'interrupted',
    final: boolean
  ): void => {
    const cleaned = turnTranscriptBuffer.trim();
    if (!cleaned) {
      if (final) {
        turnTranscriptBuffer = '';
        turnUsedOutputTranscription = false;
      }
      return;
    }
    const sourceIds = currentAssistantSourceIds();
    if (!toolSourcesAwaitNextTurn && activeToolSourceIds.length > 0 && delivery !== 'interrupted') {
      toolSourcesStampedOnTranscript = true;
    }
    callbacks.onTranscript({
      participantId: 'arbio-station',
      role: 'arbio-station',
      kind: 'assistant',
      language: turnLanguage,
      text: cleaned,
      sourceIds,
      delivery,
      recipient: 'guest',
      provider: 'gemini-live',
      modeEpoch,
      final,
    });
    if (final) {
      turnTranscriptBuffer = '';
      turnUsedOutputTranscription = false;
    }
  };

  const dispatchOutbound = (item: OutboundItem): void => {
    if (!session || closed) return;
    try {
      if (item.kind === 'audio') {
        session.sendRealtimeInput(item.payload);
      } else {
        session.sendClientContent(item.payload);
      }
    } catch (err) {
      emitHealth(
        'degraded',
        true,
        sanitizeErrorMessage(err, config, 'Voice send failed')
      );
      callbacks.onError(
        toSafeErrorPayload(err, config, 'VOICE_SEND_FAILED', 'Failed to send input to Gemini Live')
      );
    }
  };

  const flushOutboundQueue = (): void => {
    if (!ready || !session || closed) return;
    for (const item of outboundQueue.drain()) {
      dispatchOutbound(item);
    }
  };

  const emitPassiveGuidance = (guidance: Guidance): void => {
    if (closed || guidance.modeEpoch !== modeEpoch) return;
    activeGuidanceSourceIds = guidance.sourceIds.slice(0, MAX_CONTEXT_SOURCES);
    const directive = formatGuidanceDirective(guidance);
    const item: OutboundItem = {
      kind: 'client',
      bytes: Buffer.byteLength(directive, 'utf8'),
      payload: {
        turns: [{ role: 'user', parts: [{ text: directive }] }],
        // Passive context seeding: never set turnComplete=true for background coaching.
        turnComplete: false,
      },
    };
    if (ready && session) {
      dispatchOutbound(item);
    } else {
      outboundQueue.push(item);
    }
  };

  const flushDeferredGuidance = (): void => {
    if (closed || deferredGuidanceQueue.length === 0) return;
    const pendingItems = deferredGuidanceQueue.splice(0, deferredGuidanceQueue.length);
    for (const guidance of pendingItems) {
      if (guidance.modeEpoch !== modeEpoch) continue;
      if (guidance.action === 'clarify' && completedAssistantTurnsSinceGuestInput > 0) {
        continue;
      }
      emitPassiveGuidance(guidance);
    }
  };

  const completeInteraction = (hasTerminalInteractionStatus: boolean): void => {
    const wasExplicitInProgress = explicitInProgressObserved;
    if (turnTranscriptBuffer.trim().length > 0) {
      if (!suppressCurrentTurnAudio) {
        turnObservedOutputInInteraction = true;
      }
      flushTurnTranscript(
        suppressCurrentTurnAudio ? 'interrupted' : 'generated',
        true
      );
    }
    if (turnObservedOutputInInteraction && !suppressCurrentTurnAudio) {
      completedAssistantTurnsSinceGuestInput += 1;
    }

    modelTurnActive = false;
    extendedInteractionInProgress = false;
    explicitInProgressObserved = false;
    turnObservedOutputInInteraction = false;
    turnFirstAudioObserved = false;

    // A bare regular-Live `serverContent.turnComplete` (e.g. an empty post-tool utterance boundary
    // before the spoken answer) must NEVER clear post-Stop suppression by itself. Only an explicit
    // terminal interactionStatus (`IDLE` / legacy `REQUIRES_ACTION`) clears suppression here.
    if (hasTerminalInteractionStatus) {
      clearTurnSuppression(true);
    } else if (suppressCurrentTurnAudio && !suppressionHealthReported && ready && !closed) {
      suppressionHealthReported = true;
      emitHealth(
        'degraded',
        true,
        `Voice output suppressed after Stop; awaiting correlated interruption, IDLE, or text turn (${model})`
      );
    }

    activeGuidanceSourceIds = [];
    if (toolSourcesAwaitNextTurn) {
      toolSourcesAwaitNextTurn = false;
    } else if (toolSourcesStampedOnTranscript) {
      activeToolSourceIds = [];
      toolSourcesStampedOnTranscript = false;
    }

    // In Extended Thinking (or any explicitly IN_PROGRESS interaction), terminal IDLE means all
    // background reasoning and tool calls for this interaction have terminated; retire any
    // leftover unsettled dispatched lookups and notify core once via onContextCancelled so core
    // cannot later record a late repository result as answered/linkable provenance.
    if (
      hasTerminalInteractionStatus &&
      (isExtendedThinkingModel || wasExplicitInProgress) &&
      (pendingContextRequests.size > 0 || pendingToolRequests.size > 0)
    ) {
      const retiredDispatchedIds: string[] = [];
      for (const pendingId of pendingContextRequests.keys()) {
        recordBoundedKey(cancelledToolCallIds, pendingId, MAX_CANCELLED_TOOL_CALL_IDS);
        if (unsettledDispatchedIds.delete(pendingId)) {
          retiredDispatchedIds.push(pendingId);
        }
      }
      const retiredToolIds: string[] = [];
      for (const pendingId of pendingToolRequests.keys()) {
        recordBoundedKey(cancelledToolCallIds, pendingId, MAX_CANCELLED_TOOL_CALL_IDS);
        if (unsettledToolIds.delete(pendingId)) {
          retiredToolIds.push(pendingId);
        }
      }
      toolGeneration += 1;
      pendingContextRequests.clear();
      pendingToolRequests.clear();
      if (
        retiredDispatchedIds.length > 0 &&
        hasCanonicalContextCallback &&
        typeof callbacks.onContextCancelled === 'function'
      ) {
        try {
          callbacks.onContextCancelled(retiredDispatchedIds);
        } catch (err) {
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'VOICE_CONTEXT_CANCEL_ERROR',
              'Context cancellation callback failed'
            )
          );
        }
      }
      if (
        retiredToolIds.length > 0 &&
        hasExtendedToolCallback &&
        typeof callbacks.onToolCancelled === 'function'
      ) {
        try {
          callbacks.onToolCancelled(retiredToolIds);
        } catch (err) {
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'VOICE_TOOL_CANCEL_ERROR',
              'Tool cancellation callback failed'
            )
          );
        }
      }
    }

    if (!suppressCurrentTurnAudio) {
      flushDeferredGuidance();
    }
  };

  const sendTerminalToolError = (
    targetId: string,
    targetName: string,
    message: string
  ): void => {
    if (closed || !ready || suppressCurrentTurnAudio || !session?.sendToolResponse) {
      return;
    }
    const safeMsg = sanitizeErrorMessage(
      cleanBoundedText(message, MAX_CONTEXT_MESSAGE_LENGTH),
      config,
      'Context lookup unavailable; do not guess.'
    ).slice(0, MAX_CONTEXT_MESSAGE_LENGTH);
    try {
      session.sendToolResponse({
        functionResponses: [
          {
            id: targetId,
            name: targetName,
            response: {
              status: 'error',
              retryable: false,
              message: safeMsg,
              sources: [],
            },
            ...(isExtendedThinkingModel
              ? {}
              : { scheduling: FunctionResponseScheduling.WHEN_IDLE }),
          },
        ],
      });
    } catch (err) {
      const safe = toSafeErrorPayload(
        err,
        config,
        'VOICE_TOOL_RESPONSE_FAILED',
        'Failed to send terminal tool error response to Gemini Live'
      );
      emitHealth('degraded', true, safe.message);
      callbacks.onError(safe);
    }
  };

  const provideContextInternal = (
    requestId: string,
    result: VoiceContextResult,
    rethrowSendError = false
  ): void => {
    const parsedId = toolCallIdSchema.safeParse(requestId);
    if (!parsedId.success) return;
    const cleanId = parsedId.data;

    if (
      closed ||
      !ready ||
      suppressCurrentTurnAudio ||
      !hasContextLookupTool ||
      !session?.sendToolResponse
    ) {
      pendingContextRequests.delete(cleanId);
      unsettledDispatchedIds.delete(cleanId);
      return;
    }

    if (cancelledToolCallIds.has(cleanId)) {
      pendingContextRequests.delete(cleanId);
      unsettledDispatchedIds.delete(cleanId);
      return;
    }

    const pending = pendingContextRequests.get(cleanId);
    if (!pending) {
      return;
    }

    // Consume single-use correlation entry immediately to prevent duplicate completions.
    pendingContextRequests.delete(cleanId);
    unsettledDispatchedIds.delete(cleanId);

    if (pending.generation !== toolGeneration) {
      return;
    }

    const parsedResult = voiceContextResultBoundarySchema.safeParse(result);
    if (!parsedResult.success) {
      callbacks.onError({
        code: 'VOICE_INVALID_CONTEXT_RESULT',
        message: 'Rejected malformed VoiceContextResult payload',
      });
      sendTerminalToolError(
        cleanId,
        CONTEXT_LOOKUP_TOOL_NAME,
        'House information is unavailable right now; do not guess.'
      );
      return;
    }

    const speakableSources =
      parsedResult.data.status === 'ok'
        ? parsedResult.data.sources
            .filter((source) => source.maySpeak === true)
            .map((source) => {
              const title = cleanBoundedText(source.title, MAX_CONTEXT_TITLE_LENGTH);
              const excerpt = cleanBoundedText(source.excerpt, MAX_CONTEXT_EXCERPT_LENGTH);
              if (!title || !excerpt) return null;
              return {
                id: source.id,
                title,
                ...(source.page !== undefined ? { page: source.page } : {}),
                kind: source.kind,
                excerpt,
                ...(source.url ? { url: cleanBoundedText(source.url, 500) } : {}),
              };
            })
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
            .slice(0, MAX_CONTEXT_SOURCES)
        : [];

    const downgradedFromNonSpeakable =
      parsedResult.data.status === 'ok' && speakableSources.length === 0;
    const effectiveStatus: VoiceContextResult['status'] = downgradedFromNonSpeakable
      ? 'not_found'
      : parsedResult.data.status;

    const defaultMessage =
      effectiveStatus === 'ok'
        ? 'Approved apartment facts found.'
        : effectiveStatus === 'not_found'
          ? 'No approved apartment fact matched this query.'
          : 'Context lookup unavailable; do not guess.';

    const cleanedRawMessage = cleanBoundedText(
      parsedResult.data.message,
      MAX_CONTEXT_MESSAGE_LENGTH
    );
    const safeMessage = downgradedFromNonSpeakable
      ? defaultMessage
      : cleanedRawMessage
        ? sanitizeErrorMessage(cleanedRawMessage, config, defaultMessage).slice(
            0,
            MAX_CONTEXT_MESSAGE_LENGTH
          )
        : defaultMessage;

    try {
      session.sendToolResponse({
        functionResponses: [
          {
            id: cleanId,
            name: CONTEXT_LOOKUP_TOOL_NAME,
            response: {
              status: effectiveStatus,
              retryable: false,
              message: safeMessage,
              sources: speakableSources,
            },
            // Google Live API: regular gemini-3.8-live supports explicit WHEN_IDLE scheduling;
            // extended-thinking does not support explicit FunctionResponse.scheduling.
            ...(isExtendedThinkingModel
              ? {}
              : { scheduling: FunctionResponseScheduling.WHEN_IDLE }),
          },
        ],
      });
    } catch (err) {
      activeToolSourceIds = [];
      toolSourcesAwaitNextTurn = false;
      toolSourcesStampedOnTranscript = false;
      const safe = toSafeErrorPayload(
        err,
        config,
        'VOICE_TOOL_RESPONSE_FAILED',
        'Failed to send tool response to Gemini Live'
      );
      emitHealth('degraded', true, safe.message);
      callbacks.onError(safe);
      if (rethrowSendError) {
        throw new ProviderError('VOICE_TOOL_RESPONSE_FAILED', safe.message);
      }
      return;
    }

    // Install deliverable source provenance ONLY after transmission to Gemini succeeded.
    if (effectiveStatus === 'ok' && speakableSources.length > 0) {
      activeToolSourceIds = speakableSources.map((s) => s.id);
      toolSourcesAwaitNextTurn = modelTurnActive;
      toolSourcesStampedOnTranscript = false;
    }
  };

  const provideToolResultInternal = (
    requestId: string,
    result: VoiceToolResult,
    rethrowSendError = false
  ): void => {
    const parsedId = toolCallIdSchema.safeParse(requestId);
    if (!parsedId.success) return;
    const cleanId = parsedId.data;

    if (
      closed ||
      !ready ||
      suppressCurrentTurnAudio ||
      !hasExtendedToolCallback ||
      !session?.sendToolResponse
    ) {
      pendingToolRequests.delete(cleanId);
      unsettledToolIds.delete(cleanId);
      return;
    }

    if (cancelledToolCallIds.has(cleanId)) {
      pendingToolRequests.delete(cleanId);
      unsettledToolIds.delete(cleanId);
      return;
    }

    const pending = pendingToolRequests.get(cleanId);
    if (!pending) {
      return;
    }

    pendingToolRequests.delete(cleanId);
    unsettledToolIds.delete(cleanId);

    if (pending.generation !== toolGeneration) {
      return;
    }

    const parsedResult = voiceToolResultBoundarySchema.safeParse(result);
    if (!parsedResult.success) {
      callbacks.onError({
        code: 'VOICE_INVALID_TOOL_RESULT',
        message: 'Rejected malformed VoiceToolResult payload',
      });
      sendTerminalToolError(
        cleanId,
        pending.name,
        'Tool result is unavailable right now; do not guess.'
      );
      return;
    }

    const rawSources = parsedResult.data.sources;
    const speakableSources =
      parsedResult.data.status === 'ok' && Array.isArray(rawSources)
        ? rawSources
            .filter((source) => source.maySpeak === true)
            .map((source) => {
              const title = cleanBoundedText(source.title, MAX_CONTEXT_TITLE_LENGTH);
              const excerpt = cleanBoundedText(source.excerpt, MAX_CONTEXT_EXCERPT_LENGTH);
              if (!title || !excerpt) return null;
              return {
                id: source.id,
                title,
                ...(source.page !== undefined ? { page: source.page } : {}),
                kind: source.kind,
                excerpt,
                ...(source.url ? { url: cleanBoundedText(source.url, 500) } : {}),
              };
            })
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
            .slice(0, MAX_CONTEXT_SOURCES)
        : [];

    const safeData =
      parsedResult.data.status === 'ok' && parsedResult.data.data !== undefined
        ? sanitizeToolDataRecord(parsedResult.data.data, config)
        : undefined;
    const hasSafeData = safeData !== undefined && Object.keys(safeData).length > 0;
    const downgradedFromNonSpeakable =
      parsedResult.data.status === 'ok' &&
      !hasSafeData &&
      Array.isArray(rawSources) &&
      rawSources.length > 0 &&
      speakableSources.length === 0;

    const effectiveStatus: VoiceToolResult['status'] = downgradedFromNonSpeakable
      ? 'not_found'
      : parsedResult.data.status;

    const defaultMessage =
      effectiveStatus === 'ok'
        ? 'Approved guest-safe information retrieved.'
        : effectiveStatus === 'not_found'
          ? 'No approved information matched this request.'
          : 'Tool is unavailable right now; do not guess.';

    const cleanedRawMessage = cleanBoundedText(
      parsedResult.data.message,
      MAX_CONTEXT_MESSAGE_LENGTH
    );
    const safeMessage = downgradedFromNonSpeakable
      ? defaultMessage
      : cleanedRawMessage
        ? sanitizeErrorMessage(cleanedRawMessage, config, defaultMessage).slice(
            0,
            MAX_CONTEXT_MESSAGE_LENGTH
          )
        : defaultMessage;

    const responsePayload: Record<string, unknown> = {
      status: effectiveStatus,
      retryable: false,
      message: safeMessage,
    };
    if (effectiveStatus === 'ok' && hasSafeData && safeData) {
      responsePayload['data'] = safeData;
    }
    if (speakableSources.length > 0 || Array.isArray(rawSources)) {
      responsePayload['sources'] = speakableSources;
    }

    const schedulingForTool =
      FunctionResponseScheduling.WHEN_IDLE;

    try {
      session.sendToolResponse({
        functionResponses: [
          {
            id: cleanId,
            name: pending.name,
            response: responsePayload,
            ...(isExtendedThinkingModel
              ? {}
              : { scheduling: schedulingForTool }),
          },
        ],
      });
    } catch (err) {
      activeToolSourceIds = [];
      toolSourcesAwaitNextTurn = false;
      toolSourcesStampedOnTranscript = false;
      const safe = toSafeErrorPayload(
        err,
        config,
        'VOICE_TOOL_RESPONSE_FAILED',
        'Failed to send tool response to Gemini Live'
      );
      emitHealth('degraded', true, safe.message);
      callbacks.onError(safe);
      if (rethrowSendError) {
        throw new ProviderError('VOICE_TOOL_RESPONSE_FAILED', safe.message);
      }
      return;
    }

    if (effectiveStatus === 'ok' && speakableSources.length > 0) {
      activeToolSourceIds = speakableSources.map((s) => s.id);
      toolSourcesAwaitNextTurn = modelTurnActive;
      toolSourcesStampedOnTranscript = false;
    }
  };

  const handleToolCallCancellation = (msg: LiveServerMessage): void => {
    const rawIds = msg.toolCallCancellation?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) return;

    const newlyCancelledCorrelatedIds: string[] = [];
    const newlyCancelledToolIds: string[] = [];
    if (rawIds.length > MAX_CANCELLATION_IDS_PER_MESSAGE) {
      // Oversized cancellation batch: conservatively cancel all unsettled lookups on this connection
      // in bounded O(active) work rather than partially leaving excess IDs uncancelled.
      for (const activeId of unsettledDispatchedIds) {
        recordBoundedKey(cancelledToolCallIds, activeId, MAX_CANCELLED_TOOL_CALL_IDS);
        newlyCancelledCorrelatedIds.push(activeId);
      }
      for (const activeId of unsettledToolIds) {
        recordBoundedKey(cancelledToolCallIds, activeId, MAX_CANCELLED_TOOL_CALL_IDS);
        newlyCancelledToolIds.push(activeId);
      }
      pendingContextRequests.clear();
      unsettledDispatchedIds.clear();
      pendingToolRequests.clear();
      unsettledToolIds.clear();
    } else {
      for (const candidate of rawIds) {
        const parsedId = toolCallIdSchema.safeParse(candidate);
        if (!parsedId.success) continue;
        const cleanId = parsedId.data;
        recordBoundedKey(cancelledToolCallIds, cleanId, MAX_CANCELLED_TOOL_CALL_IDS);
        pendingContextRequests.delete(cleanId);
        pendingToolRequests.delete(cleanId);
        if (unsettledDispatchedIds.delete(cleanId)) {
          newlyCancelledCorrelatedIds.push(cleanId);
        }
        if (unsettledToolIds.delete(cleanId)) {
          newlyCancelledToolIds.push(cleanId);
        }
      }
    }

    if (newlyCancelledCorrelatedIds.length > 0 && typeof callbacks.onContextCancelled === 'function') {
      try {
        callbacks.onContextCancelled(newlyCancelledCorrelatedIds);
      } catch (err) {
        callbacks.onError(
          toSafeErrorPayload(
            err,
            config,
            'VOICE_CONTEXT_CANCEL_ERROR',
            'Context cancellation callback failed'
          )
        );
      }
    }
    if (newlyCancelledToolIds.length > 0 && typeof callbacks.onToolCancelled === 'function') {
      try {
        callbacks.onToolCancelled(newlyCancelledToolIds);
      } catch (err) {
        callbacks.onError(
          toSafeErrorPayload(
            err,
            config,
            'VOICE_TOOL_CANCEL_ERROR',
            'Tool cancellation callback failed'
          )
        );
      }
    }
  };

  const handleToolCallRequests = (msg: LiveServerMessage): void => {
    const rawCalls = msg.toolCall?.functionCalls;
    if (!Array.isArray(rawCalls) || rawCalls.length === 0) return;
    if (closed || suppressCurrentTurnAudio) return;

    if (rawCalls.length > MAX_TOOL_CALLS_PER_WIRE_MESSAGE) {
      // Hard wire-message admission bound: reject hostile/oversized tool batches in O(1)
      // rather than iterating unboundedly or leaving excess call IDs silently hanging.
      ready = false;
      toolGeneration += 1;
      pendingContextRequests.clear();
      pendingToolRequests.clear();
      deferredGuidanceQueue.length = 0;
      const activeSession = session;
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // Ignore close errors on protocol violation teardown
        }
      }
      const detail = `Rejected oversized Gemini toolCall batch (${rawCalls.length} > ${MAX_TOOL_CALLS_PER_WIRE_MESSAGE})`;
      emitHealth('failed', true, detail);
      callbacks.onError({
        code: 'VOICE_TOOL_MESSAGE_OVERFLOW',
        message: detail,
      });
      return;
    }

    const capturedGen = toolGeneration;
    let acceptedInMessage = 0;

    for (const rawCall of rawCalls) {
      // Never fabricate provider/tool call IDs; strictly validate ID and name first.
      const parsedCall = providerFunctionCallSchema.safeParse(rawCall);
      if (!parsedCall.success) continue;

      const callId = parsedCall.data.id;
      const callName = parsedCall.data.name;

      if (
        cancelledToolCallIds.has(callId) ||
        seenToolCallIds.has(callId) ||
        pendingContextRequests.has(callId) ||
        pendingToolRequests.has(callId)
      ) {
        continue;
      }

      recordBoundedKey(seenToolCallIds, callId, MAX_SEEN_TOOL_CALL_IDS);

      if (hasExtendedToolCallback) {
        if (!declaredToolSet.has(callName)) {
          sendTerminalToolError(
            callId,
            callName,
            'Requested tool is not available in this session. Do not guess.'
          );
          continue;
        }

        const cleanedArgs = validateAndCleanToolArgs(callName, parsedCall.data.args);
        if (!cleanedArgs) {
          sendTerminalToolError(
            callId,
            callName,
            'That tool request could not be used because the arguments were invalid. Do not guess.'
          );
          continue;
        }

        if (
          acceptedInMessage >= MAX_CALLS_PER_TOOL_MESSAGE ||
          pendingContextRequests.size + pendingToolRequests.size >= MAX_CONCURRENT_CONTEXT_REQUESTS ||
          totalContextQueriesAccepted >= MAX_CONTEXT_QUERIES_PER_SESSION
        ) {
          sendTerminalToolError(
            callId,
            callName,
            'Too many tool requests at once or in this session; continue the conversation without retrying or guessing.'
          );
          continue;
        }

        acceptedInMessage += 1;
        totalContextQueriesAccepted += 1;
        if (isExtendedThinkingModel) {
          extendedInteractionInProgress = true;
        }
        recordBoundedKey(unsettledToolIds, callId, MAX_SEEN_TOOL_CALL_IDS);
        pendingToolRequests.set(callId, {
          id: callId,
          name: callName,
          generation: capturedGen,
        });

        try {
          const toolReq: VoiceToolRequest = { id: callId, name: callName, args: cleanedArgs };
          callbacks.onToolRequest!(toolReq);
        } catch (err) {
          pendingToolRequests.delete(callId);
          unsettledToolIds.delete(callId);
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'VOICE_TOOL_REQUEST_ERROR',
              'Tool request callback failed'
            )
          );
          sendTerminalToolError(
            callId,
            callName,
            'Requested information is unavailable right now; do not guess.'
          );
        }
        continue;
      }

      if (!hasContextLookupTool || callName !== CONTEXT_LOOKUP_TOOL_NAME) {
        sendTerminalToolError(
          callId,
          callName,
          'Requested tool is not available in this session. Do not guess.'
        );
        continue;
      }

      const parsedArgs = houseContextArgsSchema.safeParse(parsedCall.data.args ?? {});
      const normalizedQuery = parsedArgs.success
        ? normalizeContextQuery(parsedArgs.data.query)
        : null;
      if (!normalizedQuery) {
        sendTerminalToolError(
          callId,
          callName,
          'That lookup request could not be used because the query was invalid. Do not guess.'
        );
        continue;
      }

      if (
        acceptedInMessage >= MAX_CALLS_PER_TOOL_MESSAGE ||
        pendingContextRequests.size + pendingToolRequests.size >= MAX_CONCURRENT_CONTEXT_REQUESTS ||
        totalContextQueriesAccepted >= MAX_CONTEXT_QUERIES_PER_SESSION
      ) {
        sendTerminalToolError(
          callId,
          callName,
          'Too many lookups at once or in this session; continue the conversation without retrying or guessing.'
        );
        continue;
      }

      acceptedInMessage += 1;
      totalContextQueriesAccepted += 1;
      if (isExtendedThinkingModel) {
        extendedInteractionInProgress = true;
      }
      if (hasCanonicalContextCallback) {
        recordBoundedKey(unsettledDispatchedIds, callId, MAX_SEEN_TOOL_CALL_IDS);
      }
      pendingContextRequests.set(callId, {
        id: callId,
        query: normalizedQuery,
        generation: capturedGen,
      });

      if (hasCanonicalContextCallback) {
        try {
          callbacks.onContextRequest!({ id: callId, query: normalizedQuery });
        } catch (err) {
          pendingContextRequests.delete(callId);
          unsettledDispatchedIds.delete(callId);
          callbacks.onError(
            toSafeErrorPayload(
              err,
              config,
              'VOICE_CONTEXT_REQUEST_ERROR',
              'Context request callback failed'
            )
          );
          sendTerminalToolError(
            callId,
            callName,
            'House information is unavailable right now; do not guess.'
          );
        }
      } else if (directLookupImpl) {
        void (async () => {
          try {
            const lookupResult = await directLookupImpl(normalizedQuery);
            const mappedSources: SourceReference[] = (lookupResult.facts ?? [])
              .filter((f) => nonEmpty(f?.id) && nonEmpty(f?.title) && nonEmpty(f?.excerpt))
              .slice(0, MAX_CONTEXT_SOURCES)
              .map((f) => ({
                id: f.id.trim(),
                title: f.title.trim(),
                ...(f.page !== undefined ? { page: f.page } : {}),
                unitId: 'direct-lookup',
                version: '1',
                excerpt: f.excerpt.trim(),
                kind: 'house' as const,
                maySpeak: true,
                mayDisplay: false,
              }));
            provideContextInternal(callId, {
              status: mappedSources.length > 0 ? 'ok' : 'not_found',
              retryable: false,
              message:
                lookupResult.note ??
                (mappedSources.length > 0
                  ? 'Approved apartment facts found.'
                  : 'No approved apartment fact matched this query.'),
              sources: mappedSources,
            });
          } catch (err) {
            provideContextInternal(callId, {
              status: 'error',
              retryable: false,
              message: sanitizeErrorMessage(
                err,
                config,
                'Apartment context lookup failed; acknowledge uncertainty without guessing.'
              ),
              sources: [],
            });
          }
        })();
      }
    }
  };

  const handleServerMessage = (msg: LiveServerMessage): void => {
    if (closed || !msg || typeof msg !== 'object') return;

    try {
      const resumption = msg.sessionResumptionUpdate;
      if (resumption && typeof resumption === 'object') {
        const handle = typeof resumption.newHandle === 'string' ? resumption.newHandle.trim() : '';
        if (resumption.resumable === true && handle.length > 0 && handle.length <= MAX_RESUMPTION_HANDLE_LENGTH) {
          resumptionHandle = handle;
        } else if (resumption.resumable === false) {
          // The server cannot resume from this point (e.g. mid tool call); keep no stale handle.
          resumptionHandle = null;
        }
      }
      if (msg.goAway) {
        // The server will close this socket soon: move to a resumed session before it does.
        void resumeSession('go_away');
      }

      handleToolCallCancellation(msg);

      const interactionStatus = extractInteractionStatus(msg);
      if (interactionStatus === 'IN_PROGRESS') {
        explicitInProgressObserved = true;
        if (isExtendedThinkingModel) {
          extendedInteractionInProgress = true;
        }
      }

      const serverContent = msg.serverContent;
      if (serverContent?.interrupted) {
        modelTurnActive = false;
        extendedInteractionInProgress = false;
        explicitInProgressObserved = false;
        turnObservedOutputInInteraction = false;
        turnFirstAudioObserved = false;
        clearTurnSuppression(true);
        toolGeneration += 1;
        pendingContextRequests.clear();
        pendingToolRequests.clear();
        deferredGuidanceQueue.length = 0;
        flushTurnTranscript('interrupted', true);
        activeGuidanceSourceIds = [];
        activeToolSourceIds = [];
        toolSourcesAwaitNextTurn = false;
        toolSourcesStampedOnTranscript = false;
        callbacks.onInterrupted?.();
        return;
      }

      if (serverContent) {
        const inTx = serverContent.inputTranscription;
        if (inTx?.text) {
          completedAssistantTurnsSinceGuestInput = 0;
          inputLanguage = mapLanguageCode(inTx.languageCode, inputLanguage);
          inputTranscriptBuffer = joinTranscriptFragments(inputTranscriptBuffer, inTx.text);
          const cleanedInput = inputTranscriptBuffer.trim();
          if (cleanedInput) {
            const isFinalInput = Boolean(inTx.finished);
            if (isFinalInput && !suppressCurrentTurnAudio) {
              pendingSpeechEndAt = nowFn();
              pendingTextPromptAt = null;
            }
            callbacks.onTranscript({
              participantId: lastGuestParticipantId,
              role: 'guest',
              kind: 'original',
              language: inputLanguage,
              text: cleanedInput,
              sourceIds: [],
              delivery: 'received',
              provider: 'gemini-live',
              modeEpoch,
              final: isFinalInput,
            });
            if (isFinalInput) {
              inputTranscriptBuffer = '';
            }
          }
        }

        const parts = serverContent.modelTurn?.parts ?? [];
        const outTx = serverContent.outputTranscription;
        const hasModelOutput = parts.length > 0 || Boolean(outTx?.text);

        if (hasModelOutput && inputTranscriptBuffer.trim().length > 0) {
          completedAssistantTurnsSinceGuestInput = 0;
          if (!suppressCurrentTurnAudio) {
            pendingSpeechEndAt = nowFn();
            pendingTextPromptAt = null;
          }
          callbacks.onTranscript({
            participantId: lastGuestParticipantId,
            role: 'guest',
            kind: 'original',
            language: inputLanguage,
            text: inputTranscriptBuffer.trim(),
            sourceIds: [],
            delivery: 'received',
            provider: 'gemini-live',
            modeEpoch,
            final: true,
          });
          inputTranscriptBuffer = '';
        }

        if (hasModelOutput && isExtendedThinkingModel) {
          extendedInteractionInProgress = true;
        }

        // Process outputTranscription and non-thought text parts BEFORE audio inlineData so that
        // when transcription and PCM arrive in the same server message, the assistant transcript
        // item exists before callbacks.onAudio fires (preserving itemId labelling & playback state).
        if (outTx?.text) {
          modelTurnActive = true;
          if (!turnUsedOutputTranscription) {
            // Prefer outputAudioTranscription over raw text parts to prevent duplication
            turnTranscriptBuffer = '';
            turnUsedOutputTranscription = true;
          }
          turnLanguage = mapLanguageCode(outTx.languageCode, turnLanguage);
          if (!suppressCurrentTurnAudio) {
            turnObservedOutputInInteraction = true;
            turnTranscriptBuffer = joinTranscriptFragments(turnTranscriptBuffer, outTx.text);
            if (outTx.finished) {
              flushTurnTranscript('generated', true);
            } else {
              flushTurnTranscript('partial', false);
            }
          }
        }

        for (const part of parts) {
          // Never expose hidden reasoning/thought tokens as observable transcript or speech.
          if (part.thought === true) {
            modelTurnActive = true;
            continue;
          }

          if (
            typeof part.text === 'string' &&
            part.text.length > 0 &&
            !turnUsedOutputTranscription
          ) {
            modelTurnActive = true;
            if (!suppressCurrentTurnAudio) {
              turnObservedOutputInInteraction = true;
              turnTranscriptBuffer = joinTranscriptFragments(turnTranscriptBuffer, part.text);
              flushTurnTranscript('partial', false);
            }
          }
        }

        for (const part of parts) {
          if (part.thought === true) {
            continue;
          }

          if (part.inlineData?.data) {
            modelTurnActive = true;
            if (!suppressCurrentTurnAudio) {
              turnObservedOutputInInteraction = true;
              if (!turnFirstAudioObserved) {
                turnFirstAudioObserved = true;
                const observedAt = nowFn();
                if (pendingTextPromptAt !== null) {
                  deps?.onTimingMetric?.({
                    kind: 'text_prompt_to_first_audio',
                    durationMs: Math.max(0, observedAt - pendingTextPromptAt),
                    model,
                  });
                  pendingTextPromptAt = null;
                } else if (pendingSpeechEndAt !== null) {
                  deps?.onTimingMetric?.({
                    kind: 'speech_end_to_first_audio',
                    durationMs: Math.max(0, observedAt - pendingSpeechEndAt),
                    model,
                  });
                  pendingSpeechEndAt = null;
                }
              }
              const rawPcm = base64ToPcm(part.inlineData.data);
              const rawRate = parsePcmSampleRateFromMimeType(
                part.inlineData.mimeType,
                24_000
              );
              const normalized = normalizeOutputSampleRate(rawPcm, rawRate);
              callbacks.onAudio({
                pcm: normalized.pcm,
                sampleRate: normalized.sampleRate,
                modeEpoch,
                recipient: 'guest',
                source: 'arbio-station',
              });
            }
          }
        }

        if (serverContent.turnComplete) {
          // Utterance boundary: finalize current spoken utterance caption, while preserving
          // extended-thinking interaction state if reasoning/tools are still IN_PROGRESS.
          if (turnTranscriptBuffer.trim().length > 0) {
            if (!suppressCurrentTurnAudio) {
              turnObservedOutputInInteraction = true;
            }
            flushTurnTranscript(
              suppressCurrentTurnAudio ? 'interrupted' : 'generated',
              true
            );
          }
          modelTurnActive = false;
        }
      }

      const requiresExplicitIdle = isExtendedThinkingModel || explicitInProgressObserved;
      const hasTerminalInteractionStatus = interactionStatus === 'IDLE';
      const interactionCompleted = requiresExplicitIdle
        ? hasTerminalInteractionStatus
        : Boolean(serverContent?.turnComplete) || hasTerminalInteractionStatus;

      if (interactionCompleted) {
        completeInteraction(hasTerminalInteractionStatus);
      }

      handleToolCallRequests(msg);
    } catch (err) {
      callbacks.onError(
        toSafeErrorPayload(
          err,
          config,
          'VOICE_MESSAGE_ERROR',
          'Error processing Gemini Live server message'
        )
      );
    }
  };

  const systemInstructionText = [
    VOICE_SYSTEM_PROMPT,
    `Initial guest language preference: ${LANGUAGE_LABELS[language]} (${language}).`,
    hasExtendedToolCallback
      ? [
          `Tools available: get_unit_context(query), get_stay_status(), get_ticket_status(), propose_ticket(summary, category, details?, urgent?, request?, requestedTime?, requestedDate?, selfHelpTried?) and answer_ticket_proposal(confirm, proposalId?)${includeWebTools ? ', search_public_web(query, category?), inspect_public_page(url, focus?) and pin_guest_card(title, body, category?, items?, url?)' : ''}.`,
          'propose_ticket only prepares a report and shows it to the guest; nothing reaches the Arbio team until the guest says yes and you call answer_ticket_proposal with confirm true. Never retry a not_found or error result.',
          ...(includeWebTools ? [PUBLIC_WEB_LOOKUP_OVERLAY] : ['Live web search is not available in this session: say so when asked about weather, opening hours or events.']),
        ].join('\n\n')
      : hasContextLookupTool
        ? `Runtime read-only context tool available: ${CONTEXT_LOOKUP_TOOL_NAME}(query). Use it once per distinct apartment fact needed by the conversation (you may look up different facts on later questions, but do not repeat or retry a lookup for the same fact when status is not_found/error or retryable is false), and never guess unverified details.`
        : 'No context lookup tool is registered in this session; never invent apartment-specific facts, codes, or promises without grounded context.',
  ].join('\n\n');

  emitHealth('connecting', true, `Connecting Gemini Live (${model})`);

  const markConnectionReady = (): void => {
    if (closed || ready) return;
    ready = true;
    deps?.onTimingMetric?.({
      kind: 'connection_setup',
      durationMs: Math.max(0, nowFn() - connectStartedAt),
      model,
    });
    emitHealth('active', true, `Gemini Live active (${model})`);
    flushOutboundQueue();
  };

  /**
   * Opens one Gemini Live socket. Session resumption is always requested, so the server sends
   * resumption handles; with a handle the new socket continues the same conversation state
   * (used for GoAway and for unexpected closes). Callbacks are bound to a socket generation so
   * a replaced socket's late events are ignored.
   */
  const openLiveSession = async (handle: string | null): Promise<GeminiLiveSessionLike> => {
    liveGeneration += 1;
    const gen = liveGeneration;
    const isCurrent = (): boolean => gen === liveGeneration && !closed;
    const liveConfig: LiveConnectConfig = {
      responseModalities: [Modality.AUDIO],
      temperature,
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName,
          },
        },
      },
      // START_SENSITIVITY_HIGH ensures soft/casual laptop mic questions are never missed,
      // while END_SENSITIVITY_LOW + an 850ms silence window lets the guest pause briefly
      // mid-sentence without getting cut off before finishing their thought.
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
          endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
          prefixPaddingMs: 200,
          silenceDurationMs: 850,
        },
      },
      contextWindowCompression: {
        triggerTokens: '100000',
        slidingWindow: {
          targetTokens: '50000',
        },
      },
      ...(isExtendedThinkingModel
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      ...(hasExtendedToolCallback
        ? {
            tools: [
              {
                functionDeclarations: buildExtendedToolDeclarations(includeWebTools),
              },
            ],
          }
        : hasContextLookupTool
          ? {
              tools: [
                {
                  functionDeclarations: [
                    {
                      name: CONTEXT_LOOKUP_TOOL_NAME,
                      description:
                        'Looks up approved read-only house guide facts and instructions for the current apartment unit.',
                      behavior: Behavior.NON_BLOCKING,
                      parametersJsonSchema: {
                        type: 'object',
                        properties: {
                          query: {
                            type: 'string',
                            description:
                              'Concise search query for the specific apartment fact or instruction needed.',
                          },
                        },
                        required: ['query'],
                        additionalProperties: false,
                      },
                    },
                  ],
                },
              ],
            }
          : {}),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: systemInstructionText }],
      },
    };
    liveConfig.sessionResumption = handle ? { handle } : {};
    return connectImpl({
      apiKey,
      model,
      apiVersion,
      config: liveConfig,
      callbacks: {
        onopen: () => {
          if (isCurrent() && !resuming) markConnectionReady();
        },
        onmessage: (msg: LiveServerMessage) => {
          if (isCurrent()) handleServerMessage(msg);
        },
        onerror: (event: unknown) => {
          if (!isCurrent() || resuming) return;
          const safe = toSafeErrorPayload(
            event,
            config,
            'VOICE_STREAM_ERROR',
            'Gemini Live WebSocket error'
          );
          emitHealth('failed', true, safe.message);
          callbacks.onError(safe);
        },
        onclose: (event: { code?: number; reason?: string } | undefined) => {
          if (!isCurrent() || resuming) return;
          const reportClosed = (): void => {
            if (closed) return;
            ready = false;
            toolGeneration += 1;
            pendingContextRequests.clear();
            pendingToolRequests.clear();
            deferredGuidanceQueue.length = 0;
            const reason = sanitizeErrorMessage(
              event?.reason || `Connection closed (${event?.code ?? 'unknown'})`,
              config,
              'Gemini Live connection closed'
            );
            emitHealth('failed', true, reason);
            callbacks.onError({
              code: 'VOICE_DISCONNECTED',
              message: reason,
            });
          };
          if (!canResume()) { reportClosed(); return; }
          // An unexpected close with a resumption handle continues the same Live session.
          ready = false;
          void resumeSession('closed').then(resumed => { if (!resumed) reportClosed(); });
        },
      },
    });
  };

  const canResume = (): boolean => !closed && !resuming && resumptionHandle !== null && resumptions < MAX_RESUMPTIONS;

  /**
   * Swaps to a resumed Live socket (GoAway or unexpected close). Outbound input is queued while
   * swapping. Tool calls pending on the old socket cannot be answered on the new one, so they are
   * dropped like after an interruption. Returns false when there is no usable handle.
   */
  resumeSession = async (reason: 'go_away' | 'closed'): Promise<boolean> => {
    if (!canResume() || !resumptionHandle) return false;
    resuming = true;
    const previous = session;
    ready = false;
    toolGeneration += 1;
    pendingContextRequests.clear();
    pendingToolRequests.clear();
    emitHealth('connecting', true, reason === 'go_away' ? 'Gemini Live asked to reconnect; resuming the session' : 'Gemini Live closed; resuming the session');
    try {
      const next = await openLiveSession(resumptionHandle);
      if (closed) {
        try { next.close(); } catch { /* already closed */ }
        return false;
      }
      session = next;
      resumptions += 1;
      try { previous?.close(); } catch { /* the old socket may already be gone */ }
      resuming = false;
      markConnectionReady();
      return true;
    } catch {
      if (reason === 'go_away' && !closed) {
        // The old socket is about to close and no longer the current one: report it now so the
        // core reconnects from scratch (restoring the transcript as context).
        resuming = false;
        try { previous?.close(); } catch { /* already closing */ }
        deferredGuidanceQueue.length = 0;
        emitHealth('failed', true, 'Gemini Live session could not be resumed');
        callbacks.onError({ code: 'VOICE_DISCONNECTED', message: 'Gemini Live session could not be resumed' });
      }
      return false;
    } finally {
      resuming = false;
    }
  };

  try {
    session = await openLiveSession(null);
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(
      err,
      config,
      'Failed to connect to Gemini Live voice'
    );
    emitHealth('failed', true, safeMsg);
    throw new ProviderError('VOICE_CONNECT_FAILED', safeMsg);
  }

  // Some SDK versions / test stubs resolve `connect()` after socket open without firing `onopen` again
  markConnectionReady();
  flushOutboundQueue();

  return {
    sendAudio(frame: AudioInput): void {
      if (closed) return;

      const check = streamTracker.accept(frame);
      if (!check.ok) {
        if (check.reason === 'invalid_pcm' || check.reason === 'invalid_sample_rate') {
          callbacks.onError({
            code: 'VOICE_INVALID_AUDIO',
            message: check.detail,
          });
        }
        return;
      }

      if (nonEmpty(frame.participantId)) {
        lastGuestParticipantId = frame.participantId;
      }

      if (check.sequenceGap > 0) {
        emitHealth(
          'degraded',
          true,
          `Detected ${check.sequenceGap} missing guest audio frame(s)`
        );
        callbacks.onError({
          code: 'VOICE_AUDIO_GAP',
          message: `Missing ${check.sequenceGap} audio frame(s) in voice input stream`,
        });
      }

      const encoded = pcmToBase64(frame.pcm);
      const item: OutboundItem = {
        kind: 'audio',
        bytes: frame.pcm.byteLength,
        payload: {
          audio: {
            data: encoded,
            mimeType: `audio/pcm;rate=${frame.sampleRate}`,
          },
        },
      };

      if (ready && session) {
        dispatchOutbound(item);
      } else {
        outboundQueue.push(item);
      }
    },

    sendText(text: string): void {
      if (closed) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      const bounded = trimmed.slice(0, MAX_TEXT_LENGTH);

      // Explicit user text unconditionally interrupts any active/stopped server generation
      // and starts a fresh turn; lift prior turn suppression and record text prompt timestamp.
      if (isInteractionBusy() || suppressCurrentTurnAudio) {
        toolGeneration += 1;
        pendingContextRequests.clear();
        pendingToolRequests.clear();
        deferredGuidanceQueue.length = 0;
      }
      modelTurnActive = false;
      extendedInteractionInProgress = false;
      explicitInProgressObserved = false;
      turnObservedOutputInInteraction = false;
      clearTurnSuppression(true);
      turnFirstAudioObserved = false;
      completedAssistantTurnsSinceGuestInput = 0;
      activeToolSourceIds = [];
      toolSourcesAwaitNextTurn = false;
      toolSourcesStampedOnTranscript = false;
      pendingTextPromptAt = nowFn();
      pendingSpeechEndAt = null;

      const item: OutboundItem = {
        kind: 'client',
        bytes: Buffer.byteLength(bounded, 'utf8'),
        payload: {
          turns: [{ role: 'user', parts: [{ text: bounded }] }],
          turnComplete: true,
        },
      };

      if (ready && session) {
        dispatchOutbound(item);
      } else {
        outboundQueue.push(item);
      }
    },

    guide(guidance: Guidance): void {
      if (closed || !guidance || typeof guidance !== 'object') return;
      if (guidance.modeEpoch !== modeEpoch) return;
      if (guidance.status === 'discarded' || guidance.action === 'wait') return;
      if (!nonEmpty(guidance.text)) return;

      // Deduplicate repeated guidance by ID, full signature, and action+normalized-text key
      const signature = buildGuidanceSignature(guidance);
      const textKey = `${guidance.action}|${normalizeGuidanceTextKey(guidance.text)}`;
      if (
        (nonEmpty(guidance.id) && appliedGuidanceIds.has(guidance.id)) ||
        appliedGuidanceSignatures.has(signature) ||
        appliedGuidanceTextKeys.has(textKey)
      ) {
        return;
      }

      // If Arbio Station already answered/clarified since the latest guest input, do not inject late
      // clarification coaching that nudges repetitive questions
      if (guidance.action === 'clarify' && completedAssistantTurnsSinceGuestInput > 0) {
        return;
      }

      if (nonEmpty(guidance.id)) {
        recordBoundedKey(appliedGuidanceIds, guidance.id, MAX_APPLIED_GUIDANCE_CACHE);
      }
      recordBoundedKey(appliedGuidanceSignatures, signature, MAX_APPLIED_GUIDANCE_CACHE);
      recordBoundedKey(appliedGuidanceTextKeys, textKey, MAX_APPLIED_GUIDANCE_CACHE);

      // Never inject clientContent mid-utterance, while guest speech is buffered/awaiting first model audio,
      // during Extended Thinking IN_PROGRESS, or while suppressed after Stop
      const guestSpeechAwaitingReply =
        inputTranscriptBuffer.trim().length > 0 || pendingSpeechEndAt !== null;
      if (isInteractionBusy() || guestSpeechAwaitingReply || suppressCurrentTurnAudio) {
        if (deferredGuidanceQueue.length >= MAX_DEFERRED_GUIDANCE) {
          deferredGuidanceQueue.shift();
        }
        deferredGuidanceQueue.push(guidance);
        return;
      }

      emitPassiveGuidance(guidance);
    },

    provideContext(requestId: string, result: VoiceContextResult): void {
      provideContextInternal(requestId, result, true);
    },

    provideToolResult(requestId: string, result: VoiceToolResult): void {
      provideToolResultInternal(requestId, result, true);
    },

    restoreContext(items: TranscriptItem[]): void {
      if (closed || !Array.isArray(items) || items.length === 0) return;

      const supersededIds = new Set<string>();
      for (const candidate of items) {
        if (nonEmpty(candidate?.supersedes)) {
          supersededIds.add(candidate.supersedes.trim());
        }
      }

      const turns: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
      for (const entry of items) {
        if (!entry || !entry.final || !nonEmpty(entry.text)) continue;
        if (supersededIds.has(entry.id)) continue;
        if (entry.kind === 'notice' || entry.kind === 'translation') continue;
        if (entry.role === 'operator' || entry.role === 'system') continue;
        if (entry.recipient !== undefined && entry.recipient !== 'guest') continue;

        const cleanText = entry.text.trim().slice(0, 600);
        if (cleanText.includes('[PRIVATE SUPERVISOR GUIDANCE')) continue;

        const isCorrected = nonEmpty(entry.supersedes) || entry.revision > 1;

        if (
          entry.kind === 'original' &&
          (entry.role === 'guest' || entry.role === 'human')
        ) {
          const tag = isCorrected ? `${entry.role}, corrected` : entry.role;
          turns.push({
            role: 'user',
            parts: [{ text: `[${tag}] ${cleanText}` }],
          });
          continue;
        }

        if (entry.kind === 'assistant' && entry.role === 'arbio-station') {
          // Never restore interrupted or never-dispatched ('generated') text as if heard
          if (entry.delivery === 'rendered') {
            turns.push({
              role: 'model',
              parts: [{ text: isCorrected ? `[corrected] ${cleanText}` : cleanText }],
            });
          } else if (
            entry.delivery === 'partial' ||
            entry.delivery === 'unknown' ||
            entry.delivery === 'queued'
          ) {
            const corrNote = isCorrected ? '; corrected' : '';
            turns.push({
              role: 'user',
              parts: [
                {
                  text: `[Arbio Station prior response — delivery=${entry.delivery}${corrNote}, not confirmed heard by guest; repeat key facts if still needed] ${cleanText}`,
                },
              ],
            });
          }
        }
      }

      const boundedTurns = turns.slice(-16);
      if (boundedTurns.length === 0) return;

      const serializedBytes = boundedTurns.reduce(
        (acc, t) => acc + Buffer.byteLength(t.parts[0]?.text ?? '', 'utf8'),
        0
      );

      const item: OutboundItem = {
        kind: 'client',
        bytes: serializedBytes,
        payload: {
          turns: boundedTurns,
          turnComplete: false,
        },
      };

      if (ready && session) {
        dispatchOutbound(item);
      } else {
        outboundQueue.push(item);
      }
    },

    interrupt(): void {
      if (closed) return;
      toolGeneration += 1;
      pendingContextRequests.clear();
      pendingToolRequests.clear();
      deferredGuidanceQueue.length = 0;
      outboundQueue.clear();
      flushTurnTranscript('interrupted', true);
      activeGuidanceSourceIds = [];
      activeToolSourceIds = [];
      toolSourcesAwaitNextTurn = false;
      toolSourcesStampedOnTranscript = false;
      pendingTextPromptAt = null;
      pendingSpeechEndAt = null;
      inputTranscriptBuffer = '';

      // Fail-closed post-Stop suppression: bare regular-Live turnComplete, elapsed time,
      // continuing silent microphone frames, and uncorrelated inputTranscription arrivals
      // never lift suppression. Only an explicit correlated boundary (serverContent.interrupted,
      // terminal interactionStatus IDLE/REQUIRES_ACTION, sendText, or close) clears it.
      if (!suppressCurrentTurnAudio) {
        suppressionHealthReported = false;
      }
      suppressCurrentTurnAudio = true;
    },

    close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }
      closePromise = (async () => {
        closed = true;
        ready = false;
        toolGeneration += 1;
        pendingContextRequests.clear();
        pendingToolRequests.clear();
        unsettledDispatchedIds.clear();
        unsettledToolIds.clear();
        deferredGuidanceQueue.length = 0;
        clearTurnSuppression();
        outboundQueue.clear();
        flushTurnTranscript('interrupted', true);
        activeGuidanceSourceIds = [];
        activeToolSourceIds = [];
        toolSourcesAwaitNextTurn = false;
        toolSourcesStampedOnTranscript = false;

        const activeSession = session;
        session = null;
        if (activeSession) {
          let closeTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              Promise.resolve().then(() => {
                try {
                  activeSession.close();
                } catch {
                  // Ignore close errors on teardown
                }
              }),
              new Promise<void>((resolve) => {
                closeTimer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
                closeTimer.unref?.();
              }),
            ]);
          } finally {
            if (closeTimer !== null) {
              clearTimeout(closeTimer);
            }
          }
        }
        emitHealth('ready', true, `Gemini Live closed (${model})`);
      })();
      return closePromise;
    },
  };
}
