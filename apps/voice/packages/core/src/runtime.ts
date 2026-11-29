import { z } from 'zod';
import type {
  AudioInput, CaseDraftSnapshot, ConversationMode, ExecutionTraceStep, GuestTicketStatusView, Guidance, Language, ProviderCallbacks, ProviderHealth, ScreenCard, SourceReference,
  SupervisorResult, TranscriptionConnection, TranscriptItem, TranslationConnection, VoiceConnection, VoiceContextResult, VoiceToolRequest, VoiceToolResult
} from '@arbio-station/voice-contracts';
import { languageSchema } from '@arbio-station/voice-contracts';
import { gateGuidance, GUIDANCE_NEWER_SPEECH, type GateDecision, type GuidanceRequest } from './guidance';
import { LIMITS } from './limits';
import type { ContextPort, ProviderPort } from './ports';
import type { EventActor, SessionRecord } from './records';
import type { NewTranscriptItem, SessionStore } from './store';
import { buildSnapshot } from './views';

export type SourceRole = 'guest' | 'human';
export interface OutboundAudio { pcm: Uint8Array; sampleRate: number; modeEpoch: number; itemId?: string; recipient: SourceRole; source: 'arbio-station' | 'translation' }

/** Fan-out targets. The server maps these to role-filtered WebSocket sends. */
export interface RuntimeSink {
  snapshotChanged(sessionId: string): void;
  /** Private guidance: must only reach human/operator sockets. */
  guidance(sessionId: string, guidance: Guidance): void;
  audio(sessionId: string, audio: OutboundAudio): void;
  /** `recipients` omitted means every participant (mode change / operator stop). */
  stopped(sessionId: string, modeEpoch: number, recipients?: SourceRole[]): void;
  /** Live editable guest case draft snapshot (must be guest-sanitized for guest sockets). */
  caseDraft?(sessionId: string, draft: CaseDraftSnapshot): void;
  /** Strictly guest-visible ticket status updates. */
  ticketStatus?(sessionId: string, tickets: GuestTicketStatusView[]): void;
  /** Real-time AI execution trace steps (staff/operator ONLY; never sent to guest sockets). */
  trace?(sessionId: string, step: ExecutionTraceStep): void;
}

export interface RuntimeDeps {
  store: SessionStore;
  providers: ProviderPort;
  context: ContextPort;
  sink: RuntimeSink;
  now?: () => number;
  warn?: (message: string) => void;
}

export interface ClientAudioFrame { pcm: string; sampleRate: 16000 | 24000; sequence: number; modeEpoch: number }
/**
 * `stale_epoch`/`stale_sequence`/`muted`/`not_in_conversation` are expected for frames already in
 * flight during a normal transition. `invalid_epoch` (a frame claiming a future epoch) is not.
 */
export type AudioRejection = 'session_ended' | 'not_joined' | 'muted' | 'stale_epoch' | 'invalid_epoch' | 'stale_sequence' | 'invalid_audio' | 'rate_limited' | 'not_in_conversation';

type SlotKind = 'voice' | 'stt' | 'translation';
interface Slot<T> {
  key: string; kind: SlotKind; role: SourceRole; participantId: string; epoch: number; gen: number; conn: T | null; closed: boolean;
  connectedAt?: number;
  protectedOutput?: { text: string; final: boolean; blocked: boolean; denied?: boolean; bytes: number; audio: OutboundAudio[] };
  /** Set by a participant stop: this generation's output stream is halted (see LIMITS.stopSuppressMs). */
  haltStartedAt?: number;
  haltUntil?: number;
  /** Provider-marked turn boundary: any new output item ends the halt (no minimum window). */
  haltEndsOnAnyNewItem?: boolean;
}

const other = (role: SourceRole): SourceRole => (role === 'guest' ? 'human' : 'guest');
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const CODE_WITHHELD_LINE = 'For your security, I cannot read access codes aloud. Please check the secure guest app.';
const LABEL: Record<SourceRole, string> = { guest: 'guest', human: 'human' };

const providerItemSchema = z.object({
  participantId: z.string().max(100).optional(),
  role: z.string().max(20).optional(),
  kind: z.enum(['original', 'assistant', 'translation', 'notice']),
  language: z.string().max(10).optional(),
  text: z.string().max(LIMITS.maxTextLength),
  startMs: z.number().finite().nonnegative().optional(),
  endMs: z.number().finite().nonnegative().optional(),
  sourceIds: z.array(z.string().max(100)).max(LIMITS.maxSourceIdsPerItem).optional(),
  modeEpoch: z.number().int().nonnegative(),
  final: z.boolean(),
  provider: z.string().max(80).optional(),
  delivery: z.string().max(20).optional()
});

/**
 * Bounds for model-requested, read-only house-context lookups (`get_house_context`). Counts and
 * windows are per voice connection generation; a rejoined connection starts a fresh budget.
 */
export const CONTEXT_LOOKUP = {
  maxIdChars: 128,
  maxQueryChars: 500,
  /** Simultaneously running lookups per voice connection. */
  maxActive: 2,
  windowMs: 10_000,
  maxPerWindow: 6,
  maxPerConnection: 120,
  /** Local repository search only; no supervisor inference sits on this path. */
  timeoutMs: 4_000,
  maxRepositoryResults: 100,
  maxSources: 3,
  maxTitleChars: 120,
  maxExcerptChars: 600,
  /** Recently seen request IDs per connection (duplicate/replay rejection). */
  maxSeenIds: 256,
  maxCancelIds: 64,
  /** Model-influenced lookup evidence events recorded per connection (bounds the event log). */
  maxLoggedPerConnection: 50,
  /** Delivered source IDs remembered per connection for assistant transcript linkage. */
  maxLinkableSourceIds: 200
} as const;

/** Fixed, concise, model-facing messages. Never derived from repository or supervisor text. */
export const CONTEXT_MESSAGES = {
  ok: 'Approved house information found. Answer only from these sources.',
  not_found: 'No approved house information covers this. Say you cannot confirm it; do not guess.',
  error: 'House information is unavailable right now. Say you cannot confirm it; do not guess.',
  busy: 'Too many lookups at once. Continue the conversation without this one; do not guess.',
  invalid: 'That lookup request could not be used. Do not guess.'
} as const;

const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g;
const oneLine = (value: string, max: number): string => value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Non-space printable ASCII: identical to the provider adapter's opaque tool-call ID rule. */
const PRINTABLE_ID = /^[\x21-\x7E]+$/;
/**
 * Opaque call ID, exactly as the provider adapter validates it (1–128 non-space printable
 * ASCII). No trimming here: the provider already forwards its cleaned ID, so any whitespace
 * means the value did not come through that boundary.
 */
const contextCallIdSchema = z.string().min(1).max(CONTEXT_LOOKUP.maxIdChars).regex(PRINTABLE_ID);
/** Trust boundary for provider-issued tool calls (real model call IDs only). */
const contextRequestSchema = z.object({ id: contextCallIdSchema, query: z.unknown() });
const contextQuerySchema = z.string().max(CONTEXT_LOOKUP.maxQueryChars * 4)
  .transform(value => oneLine(value, CONTEXT_LOOKUP.maxQueryChars + 1))
  .pipe(z.string().min(1).max(CONTEXT_LOOKUP.maxQueryChars));
const contextCancelIdSchema = contextCallIdSchema;

/**
 * Trust boundary for repository output: anything not matching is excluded (fail closed). Every
 * accepted field also satisfies the provider's VoiceContextResult boundary (source IDs trimmed,
 * non-empty and ≤240; pages positive integers ≤10 000; non-empty version), so a result core
 * records as answered is never silently rejected downstream. Source IDs are additionally
 * limited to the transcript linkage bound (100) so an answered source stays linkable.
 */
const repositorySourceSchema = z.object({
  id: z.string().min(1).max(100).regex(PRINTABLE_ID),
  title: z.string().max(2_000),
  page: z.number().int().positive().max(10_000).optional(),
  unitId: z.string().min(1).max(100),
  version: z.string().min(1).max(100),
  excerpt: z.string().max(50_000),
  kind: z.enum(['house', 'history', 'web']),
  maySpeak: z.boolean(),
  mayDisplay: z.boolean(),
  url: z.string().max(2_048).optional(),
  publishedAt: z.string().max(80).optional()
});

const toolScreenCardSchema = z.object({
  id: z.string().min(1).max(100).regex(PRINTABLE_ID),
  kind: z.enum(['instruction', 'source', 'notification', 'warning']),
  title: z.string().min(1).max(200),
  body: z.string().max(1_200),
  sourceIds: z.array(z.string().min(1).max(100).regex(PRINTABLE_ID)).max(20).default([]),
  simulated: z.boolean().optional(),
  url: z.string().max(2_048).optional(),
  category: z.enum(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house']).optional(),
  items: z.array(z.string().min(1).max(300)).max(8).optional()
});

function safeCardHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '127.0.0.1' || host === '::1') {
      return undefined;
    }
    return parsed.toString().slice(0, 2_048);
  } catch {
    return undefined;
  }
}

const contextResult = (status: VoiceContextResult['status'], message: string, sources: SourceReference[] = []): VoiceContextResult =>
  ({ status, retryable: false, message, sources });

const voiceToolNameSchema = z.string().min(1).max(80).regex(PRINTABLE_ID);
const voiceToolRequestSchema = z.object({
  id: contextCallIdSchema,
  name: voiceToolNameSchema,
  args: z.record(z.string().max(120), z.unknown()).default({})
});
const voiceToolResultSchema = z.object({
  status: z.enum(['ok', 'not_found', 'error']),
  retryable: z.literal(false),
  message: z.string().max(2_000),
  data: z.record(z.string().max(120), z.unknown()).optional(),
  sources: z.array(z.unknown()).max(CONTEXT_LOOKUP.maxRepositoryResults).optional(),
  cards: z.array(z.unknown()).max(4).optional()
});

const VOICE_TOOL_MAX_ACTIVE = 4;

const toolResult = (
  status: VoiceToolResult['status'],
  message: string,
  extra?: { data?: Record<string, unknown>; sources?: SourceReference[]; cards?: ScreenCard[] }
): VoiceToolResult => ({
  status,
  retryable: false,
  message,
  ...(extra?.data ? { data: extra.data } : {}),
  ...(extra?.sources ? { sources: extra.sources } : {}),
  ...(extra?.cards ? { cards: extra.cards } : {})
});

const toolTraceId = (requestId: string): string => `trc_tool_${requestId}`.slice(0, 120);

interface ContextLookup {
  key: string;
  id: string;
  query: string;
  startedAtMs: number;
  startedAt: string;
  slot: Slot<VoiceConnection>;
  epoch: number;
  /** Resolves the lookup race early (cancel/close/mode change); idempotent. */
  abort: () => void;
}
interface PendingVoiceToolCall {
  key: string;
  id: string;
  name: string;
  args: Record<string, unknown>;
  startedAtMs: number;
  startedAt: string;
  slot: Slot<VoiceConnection>;
  epoch: number;
  abort: () => void;
}
interface LookupBudget { windowStart: number; inWindow: number; total: number; logged: number; seen: Set<string> }

/**
 * Fixed guest-safe reply templates for the text/demo path. Private supervisor guidance text is
 * never copied to the guest; only these templates and approved speakable source excerpts are.
 */
export const GUEST_REPLY: Record<'unconfirmed' | 'clarify' | 'fromSource' | 'onScreen', Record<Language, string>> = {
  unconfirmed: {
    en: 'I cannot confirm that from the approved house information yet.',
    de: 'Das kann ich anhand der freigegebenen Hausinformationen noch nicht bestätigen.',
    fr: 'Je ne peux pas encore le confirmer à partir des informations approuvées du logement.',
    it: 'Non posso ancora confermarlo dalle informazioni approvate della casa.'
  },
  clarify: {
    en: 'Could you tell me a little more about that?',
    de: 'Können Sie mir dazu bitte etwas mehr sagen?',
    fr: 'Pouvez-vous m’en dire un peu plus, s’il vous plaît ?',
    it: 'Può dirmi qualcosa in più a riguardo?'
  },
  fromSource: {
    en: 'The approved house information says:',
    de: 'In den freigegebenen Hausinformationen steht:',
    fr: 'Les informations approuvées du logement indiquent :',
    it: 'Le informazioni approvate della casa dicono:'
  },
  onScreen: {
    en: 'I found this in the approved house information; it is shown on your screen.',
    de: 'Ich habe das in den freigegebenen Hausinformationen gefunden; es wird auf Ihrem Bildschirm angezeigt.',
    fr: 'J’ai trouvé cela dans les informations approuvées du logement ; c’est affiché sur votre écran.',
    it: 'Ho trovato questo nelle informazioni approvate della casa; è mostrato sullo schermo.'
  }
};

/** Applies a text guard to every string in a JSON-like value (bytes and non-strings pass through). */
export function guardDeep<T>(value: T, guard: (text: string) => string, depth = 0): T {
  if (typeof value === 'string') return guard(value) as T;
  if (depth > 12 || value === null || typeof value !== 'object' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(item => guardDeep(item, guard, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = guardDeep(item, guard, depth + 1);
  return out as T;
}

/** Wraps a voice connection so every text path to the model passes the guard. Audio is untouched. */
export function guardVoiceConnection(conn: VoiceConnection, guard: (text: string) => string): VoiceConnection {
  const wrapped: VoiceConnection = {
    sendAudio: frame => conn.sendAudio(frame),
    sendText: text => conn.sendText(guard(text)),
    guide: guidance => conn.guide(guardDeep(guidance, guard)),
    interrupt: () => conn.interrupt(),
    close: () => conn.close()
  };
  if (conn.announce) wrapped.announce = (text, epoch) => conn.announce!(guard(text), epoch);
  if (conn.provideContext) wrapped.provideContext = (id, result) => conn.provideContext!(id, guardDeep(result, guard));
  if (conn.provideToolResult) wrapped.provideToolResult = (id, result) => conn.provideToolResult!(id, guardDeep(result, guard));
  if (conn.restoreContext) wrapped.restoreContext = items => conn.restoreContext!(guardDeep(items, guard));
  return wrapped;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); timer.unref?.(); })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Builds the guest-visible text reply (no live voice). Never echoes supervisor text: answers
 * quote only an approved, speak-permitted excerpt (or point at the displayed card); clarify uses
 * a fixed localized prompt; everything else is an honest "cannot confirm".
 */
export function guestReply(decision: Pick<GateDecision, 'guidance' | 'speakable' | 'speakableSources' | 'card'>, language: Language): { text: string; sourceIds: string[] } {
  const g = decision.guidance;
  if (g.status === 'applied' && g.action === 'answer' && decision.speakable && decision.speakableSources.length > 0) {
    if (decision.card) return { text: GUEST_REPLY.onScreen[language], sourceIds: [...decision.card.sourceIds] };
    const source = decision.speakableSources[0]!;
    const excerpt = source.excerpt.replace(/\s+/g, ' ').trim().slice(0, 240);
    if (excerpt) return { text: `${GUEST_REPLY.fromSource[language]} “${excerpt}”`, sourceIds: [source.id] };
  }
  if (g.status === 'applied' && g.action === 'clarify') return { text: GUEST_REPLY.clarify[language], sourceIds: [] };
  return { text: GUEST_REPLY.unconfirmed[language], sourceIds: [] };
}

const safe = (value: string, max = 200): string => value.replace(/[\r\n\t]+/g, ' ').slice(0, max);

/**
 * Per-session media/provider orchestration. Lifecycle operations (join/leave/mode/end) are
 * serialised; audio/text handling is synchronous against current connection slots. Every
 * provider callback is bound to a slot generation and mode epoch so late output from a
 * replaced connection is dropped. Generated audio only flows to the sink — never back into
 * any `sendAudio`.
 */
export class SessionRuntime {
  private readonly store: SessionStore;
  private readonly providers: ProviderPort;
  private readonly context: ContextPort;
  private readonly sink: RuntimeSink;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  private voice: Slot<VoiceConnection> | null = null;
  private readonly stt = new Map<SourceRole, Slot<TranscriptionConnection>>();
  private readonly protectedSpeeches = new Map<() => void, SourceRole>();
  private readonly translators = new Map<SourceRole, Slot<TranslationConnection>>();
  private readonly health = new Map<string, ProviderHealth>();
  private readonly resourceGaps = new Map<string, string>();
  private readonly partials = new Map<string, string>();
  private readonly suppressedItems = new Set<string>();
  /** Latest generated transcript item per slot generation, used to label outbound audio with our own IDs. */
  private readonly slotItems = new Map<number, string>();
  private readonly queuedItems = new Set<string>();
  private readonly audioState = new Map<SourceRole, { epoch: number; last: number; windowStart: number; bytes: number; frames: number; rateGapId?: string }>();
  private readonly lastStopAt = new Map<string, number>();
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  private readonly retryAttempts = new Map<string, number>();
  /** A typed reply whose guidance was discarded for newer guest speech is owed by the next run. */
  private replyOwed = false;
  private readonly textWindows = new Map<SourceRole, { start: number; count: number; chars: number }>();
  private readonly lastMissingGapAt = new Map<SourceRole, number>();
  private generation = 0;
  private traceSeq = 0;
  private chain: Promise<void> = Promise.resolve();
  private ended = false;
  private endPromise: Promise<void> | null = null;
  private supervisorBusy = false;
  private supervisorPending: { role: SourceRole; text: string; triggerItemId?: string; reply: boolean } | null = null;
  private supervisorIdle: Promise<void> = Promise.resolve();
  /** Pending model-requested context lookups keyed by `${slot generation}:${request id}`. */
  private readonly lookups = new Map<string, ContextLookup>();
  /** Pending extended voice tool calls keyed by `${slot generation}:${request id}`. */
  private readonly toolCalls = new Map<string, PendingVoiceToolCall>();
  private readonly lookupBudgets = new Map<number, LookupBudget>();
  private readonly lookupTasks = new Set<Promise<void>>();
  /**
   * Source IDs this runtime itself delivered as speakable `ok` lookup evidence, per voice slot
   * generation. Only these may be linked to that connection's assistant transcript items.
   */
  private readonly providedSources = new Map<number, Set<string>>();
  private lastVoiceActivityAt = 0;
  private missedVadTimer: NodeJS.Timeout | null = null;
  /** Test/diagnostic counters; contain no content. */
  readonly stats = {
    staleOutputsDropped: 0, audioFramesRouted: 0, outboundAudio: 0, haltedAudioDropped: 0,
    contextLookupsStarted: 0, contextLookupsAnswered: 0, contextLookupsRejected: 0, contextLookupsDropped: 0
  };

  constructor(readonly sessionId: string, deps: RuntimeDeps) {
    this.store = deps.store;
    this.providers = deps.providers;
    this.context = deps.context;
    this.sink = deps.sink;
    this.now = deps.now ?? Date.now;
    this.warn = deps.warn ?? (() => undefined);
  }

  get isEnded(): boolean { return this.ended; }

  private record(): SessionRecord | undefined { return this.store.get(this.sessionId); }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(task, task).catch(() => { this.warn('Session lifecycle task failed.'); });
    this.chain = next;
    return next;
  }

  /** Idle when all serialized lifecycle work and supervisor jobs have completed (used by tests). */
  async settled(): Promise<void> {
    for (let i = 0; i < 5; i += 1) { await this.chain; await this.supervisorIdle; await Promise.allSettled([...this.lookupTasks]); }
  }

  // ---- health -----------------------------------------------------------------------------

  providerHealth(): ProviderHealth[] {
    const merged = new Map<string, ProviderHealth>();
    for (const item of this.providers.health()) merged.set(item.id, item);
    for (const [id, item] of this.health) merged.set(id, item);
    return [...merged.values()];
  }

  isDemo(): boolean {
    const caps = this.providers.capabilities;
    return !(caps.voice && caps.supervisor && caps.transcription);
  }

  private setHealth(slotKey: string, health: ProviderHealth): void {
    const entry: ProviderHealth = { id: slotKey, label: safe(health.label, 80), configured: health.configured, state: health.state };
    if (health.detail) entry.detail = safe(health.detail);
    this.health.set(slotKey, entry);
    this.sink.snapshotChanged(this.sessionId);
  }

  /** One open gap per resource path: a second failure reason never orphans the first open gap. */
  private resourceGap(key: string, reason: string, participantId?: string): void {
    const record = this.record();
    if (!record) return;
    const tracked = this.resourceGaps.get(key);
    if (tracked && record.gaps.some(g => g.id === tracked && !g.endedAt)) return;
    const gap = this.store.openGap(this.sessionId, reason, participantId);
    this.resourceGaps.set(key, gap.id);
  }

  /** Evidence logging that can never throw (the record may be purged while async work runs). */
  private log(type: string, actor: EventActor, detail?: Parameters<SessionStore['logEvent']>[3]): void {
    if (!this.record()) return;
    try { this.store.logEvent(this.sessionId, type, actor, detail); } catch { this.warn('Session event could not be recorded.'); }
  }

  /** Safe trace emission: trace failures can never disrupt audio, tool calls, or session runtime. */
  private emitTrace(step: ExecutionTraceStep): void {
    try {
      this.sink.trace?.(this.sessionId, step);
    } catch {
      this.warn('Execution trace sink failed.');
    }
  }

  private emitSpeechTrace(item: TranscriptItem): void {
    if (item.kind === 'notice') return;
    const nodeName =
      item.kind === 'assistant'
        ? 'Assistant Voice Reply'
        : item.kind === 'translation'
          ? 'Translation'
          : item.role === 'human'
            ? 'Human Speech / STT'
            : 'Guest Speech / STT';
    const preview = oneLine(item.text, 160) || '(empty transcript)';
    this.emitTrace({
      id: `trc_speech_${item.id}`.slice(0, 120),
      sessionId: this.sessionId,
      stage: 'speech',
      nodeName,
      status: item.delivery === 'interrupted' ? 'warning' : 'ok',
      startedAt: item.timestamp,
      completedAt: item.timestamp,
      durationMs: 0,
      summary: preview,
      provider: safe(item.provider, 120),
      input: {
        role: item.role,
        kind: item.kind,
        language: item.language,
        modeEpoch: item.modeEpoch
      },
      output: {
        text: item.text,
        delivery: item.delivery,
        sourceIds: item.sourceIds
      }
    });
  }

  private closeResourceGap(key: string): void {
    const gapId = this.resourceGaps.get(key);
    if (!gapId) return;
    this.resourceGaps.delete(key);
    this.store.closeGaps(this.sessionId, gap => gap.id === gapId);
  }

  private operatorNotice(text: string): void {
    const record = this.record();
    if (!record || record.status !== 'active') return;
    this.store.appendTranscript(this.sessionId, {
      participantId: 'system', role: 'system', kind: 'notice', language: 'en', text: safe(text, 500), sourceIds: [],
      delivery: 'generated', recipient: 'operator', provider: 'arbio-station-core', modeEpoch: record.modeEpoch, final: true
    });
  }

  // ---- slots ------------------------------------------------------------------------------

  private newSlot<T>(kind: SlotKind, role: SourceRole, participantId: string, epoch: number): Slot<T> {
    this.generation += 1;
    const key = kind === 'voice' ? 'voice' : `${kind}:${role}`;
    return { key, kind, role, participantId, epoch, gen: this.generation, conn: null, closed: false };
  }

  private isLive(slot: Slot<unknown>): boolean {
    if (slot.closed || this.ended) return false;
    if (slot.kind === 'voice') return this.voice === slot;
    if (slot.kind === 'stt') return this.stt.get(slot.role) === slot;
    return this.translators.get(slot.role) === slot;
  }

  private async closeSlot(slot: Slot<{ close(): Promise<void>; interrupt?: () => void }> | null | undefined): Promise<void> {
    if (!slot || slot.closed) return;
    slot.closed = true;
    if (slot.kind === 'voice') this.dropLookups(lookup => lookup.slot === slot, 'connection_closed', slot.gen);
    this.closeResourceGap(this.connectingGapKey(slot));
    this.finalizePartials(slot.gen, slot.kind !== 'stt');
    const conn = slot.conn;
    slot.conn = null;
    if (!conn) return;
    try { conn.interrupt?.(); } catch { /* provider already failed */ }
    try { await withTimeout(conn.close(), LIMITS.providerCloseTimeoutMs, 'close'); } catch { this.warn(`Provider ${slot.kind} close did not finish cleanly.`); }
  }

  private callbacks(slot: Slot<unknown>): ProviderCallbacks {
    return {
      onTranscript: item => { try { this.onProviderTranscript(slot, item); } catch { this.warn('Dropped malformed provider transcript.'); } },
      onAudio: audio => { try { this.onProviderAudio(slot, audio); } catch { this.warn('Dropped malformed provider audio.'); } },
      onOutputComplete: () => this.completeProtectedOutput(slot),
      onHealth: health => {
        if (!this.isLive(slot)) return;
        try {
          this.setHealth(slot.key, health);
          if (!slot.conn) return; // connect-phase failures are handled by connectSlot
          if (health?.state === 'failed') this.retire(slot);
          else if (health?.state === 'active') this.closeResourceGap(slot.key);
        } catch { this.warn('Dropped malformed provider health.'); }
      },
      onError: error => {
        if (!this.isLive(slot)) return;
        try {
          this.onProviderError(slot, error);
          if (slot.conn && /DISCONNECT|CLOSED/i.test(String(error?.code ?? ''))) this.retire(slot);
        } catch { this.warn('Dropped malformed provider error.'); }
      },
      onInterrupted: () => {
        if (!this.isLive(slot) || slot.kind === 'stt') return;
        try { this.providerInterrupted(slot); } catch { this.warn('Provider interruption could not be applied.'); }
      },
      // Only the voice connection may register the read-only context tool; supplying these
      // callbacks is what tells the provider the application can actually service it.
      ...(slot.kind === 'voice' ? {
        onContextRequest: (request: unknown) => {
          try { this.onContextRequest(slot as Slot<VoiceConnection>, request); } catch { this.warn('Dropped malformed context request.'); }
        },
        onContextCancelled: (requestIds: unknown) => {
          try { this.onContextCancelled(slot as Slot<VoiceConnection>, requestIds); } catch { this.warn('Dropped malformed context cancellation.'); }
        },
        ...(typeof this.context.executeVoiceTool === 'function' ? {
          onToolRequest: (request: unknown) => {
            try { this.onToolRequest(slot as Slot<VoiceConnection>, request); } catch { this.warn('Dropped malformed voice tool request.'); }
          },
          onToolCancelled: (requestIds: unknown) => {
            try { this.onToolCancelled(slot as Slot<VoiceConnection>, requestIds); } catch { this.warn('Dropped malformed voice tool cancellation.'); }
          }
        } : {})
      } : {})
    };
  }

  private async connectSlot<T extends { close(): Promise<void> }>(slot: Slot<T>, label: string, connect: (callbacks: ProviderCallbacks) => Promise<T>, prepare?: (conn: T) => void): Promise<void> {
    const callbacks = this.callbacks(slot);
    this.setHealth(slot.key, { id: slot.key, label, configured: true, state: 'connecting' });
    try {
      const pending = connect(callbacks);
      const conn = await withTimeout(pending, LIMITS.providerConnectTimeoutMs, label).catch(error => {
        // A connection that resolves after timeout must still be closed.
        pending.then(late => late.close().catch(() => undefined), () => undefined);
        throw error;
      });
      if (!this.isLive(slot)) { await conn.close().catch(() => undefined); return; }
      // Runs before the slot accepts any client frame or text.
      prepare?.(conn);
      if (!this.isLive(slot)) { await conn.close().catch(() => undefined); return; }
      slot.conn = conn;
      slot.connectedAt = this.now();
      this.closeResourceGap(slot.key);
      const current = this.health.get(slot.key);
      if (!current || current.state === 'connecting') this.setHealth(slot.key, { id: slot.key, label, configured: true, state: 'active' });
    } catch {
      if (!this.isLive(slot)) return;
      this.setHealth(slot.key, { id: slot.key, label, configured: true, state: 'failed', detail: 'Connection failed.' });
      this.resourceGap(slot.key, `${label} failed to connect; this path is not processed.`, slot.kind === 'voice' ? undefined : slot.participantId);
      this.operatorNotice(`${label} failed to connect.`);
      // Drop the dead slot so a later reconcile can retry instead of keeping a null connection forever.
      this.detach(slot);
      slot.closed = true;
      this.scheduleRetry(slot.key);
    } finally {
      // The connecting window is over either way (a failure keeps its own open gap).
      this.closeResourceGap(this.connectingGapKey(slot));
    }
  }

  /** Removes a slot from its map (if still current) so nothing else is routed to it. */
  private detach(slot: Slot<unknown>): void {
    if (slot.kind === 'voice') { if (this.voice === slot) this.voice = null; }
    else if (slot.kind === 'stt') { if (this.stt.get(slot.role) === slot) this.stt.delete(slot.role); }
    else if (this.translators.get(slot.role) === slot) this.translators.delete(slot.role);
  }

  /**
   * A connected provider path reported failure/disconnect: retire it, keep the coverage gap open
   * and schedule a bounded reconnect. The gap closes only when a new connection succeeds.
   */
  private retire(slot: Slot<unknown>): void {
    if (!this.isLive(slot)) return;
    this.detach(slot); // synchronously inert: isLive() is now false for every later callback
    if (slot.kind === 'voice') this.dropLookups(lookup => lookup.slot === slot, 'connection_lost', slot.gen);
    const label = this.health.get(slot.key)?.label ?? slot.key;
    this.setHealth(slot.key, { id: slot.key, label, configured: true, state: 'failed', detail: 'Connection lost; reconnecting.' });
    this.resourceGap(slot.key, `${label} connection lost; this path is not processed until it reconnects.`, slot.kind === 'voice' ? undefined : slot.participantId);
    this.operatorNotice(`${label} connection lost.`);
    if (slot.connectedAt !== undefined && this.now() - slot.connectedAt >= LIMITS.providerStableMs) this.retryAttempts.delete(slot.key);
    // Close outside the provider's own callback stack to avoid re-entrant teardown.
    const closable = slot as Slot<{ close(): Promise<void>; interrupt?: () => void }>;
    void Promise.resolve().then(() => this.closeSlot(closable)).catch(() => undefined);
    this.scheduleRetry(slot.key);
  }

  private scheduleRetry(key: string): void {
    if (this.ended || this.retryTimers.has(key)) return;
    const attempts = this.retryAttempts.get(key) ?? 0;
    if (attempts >= LIMITS.providerRetryMax) {
      this.operatorNotice(`${key} did not recover after ${attempts} reconnect attempts; change mode or rejoin to retry.`);
      return;
    }
    this.retryAttempts.set(key, attempts + 1);
    const timer = setTimeout(() => {
      this.retryTimers.delete(key);
      if (this.ended) return;
      this.log('provider_reconnect', 'system', { slot: key, attempt: attempts + 1 });
      void this.enqueue(() => this.reconcile());
    }, LIMITS.providerRetryBaseMs * 2 ** attempts);
    timer.unref?.();
    this.retryTimers.set(key, timer);
  }

  private async ensureStt(role: SourceRole): Promise<void> {
    const record = this.record();
    const participant = this.store.participantFor(this.sessionId, role);
    if (!record || record.status !== 'active' || !participant?.connected || this.stt.has(role)) return;
    const label = `Original transcription (${LABEL[role]})`;
    if (!this.providers.capabilities.transcription) {
      this.health.set(`stt:${role}`, { id: `stt:${role}`, label, configured: false, state: 'unconfigured' });
      this.resourceGap(`stt:${role}`, `${label} not configured; speech is not transcribed.`, participant.id);
      return;
    }
    const slot = this.newSlot<TranscriptionConnection>('stt', role, participant.id, record.modeEpoch);
    this.stt.set(role, slot);
    await this.connectSlot(slot, label, cb => this.providers.connectTranscription({ language: participant.language, role, participantId: participant.id, modeEpoch: slot.epoch }, cb));
  }

  private async ensureVoice(): Promise<void> {
    const record = this.record();
    const guest = this.store.participantFor(this.sessionId, 'guest');
    if (!record || record.status !== 'active' || record.mode !== 'ai' || !guest?.connected || this.voice) return;
    const label = 'Arbio Station voice';
    if (!this.providers.capabilities.voice) {
      this.health.set('voice', { id: 'voice', label, configured: false, state: 'unconfigured' });
      this.resourceGap('voice', 'Arbio Station voice not configured; guest audio is not answered (typed demo replies only).', guest.id);
      return;
    }
    const slot = this.newSlot<VoiceConnection>('voice', 'guest', guest.id, record.modeEpoch);
    this.voice = slot;
    await this.connectSlot(slot, label, cb => this.providers.connectVoice(record.language, slot.epoch, cb).then(conn => this.guarded(conn)), conn => {
      // Seed only observable public conversation (the guest's own view), including intervening
      // human turns, before any guest frame/text reaches the new connection. Private guidance,
      // operator notices, superseded revisions and guest→human renditions are not in that view.
      const current = this.record();
      if (!current || !conn.restoreContext) return;
      const history = buildSnapshot(current, 'guest', [], false).transcript.filter(item => item.final && item.kind !== 'notice');
      if (history.length === 0) return;
      try { conn.restoreContext(history); }
      catch { this.log('provider_error', 'provider', { slot: slot.key, code: 'context_restore_failed' }); }
    });
  }

  private async ensureTranslator(role: SourceRole): Promise<void> {
    const record = this.record();
    const participant = this.store.participantFor(this.sessionId, role);
    if (!record || record.status !== 'active' || record.mode !== 'translated' || !participant?.connected || this.translators.has(role)) return;
    const sourceLanguage = role === 'guest' ? record.language : record.humanLanguage;
    const targetLanguage = role === 'guest' ? record.humanLanguage : record.language;
    const label = `Translation ${LABEL[role]}→${LABEL[other(role)]}`;
    const key = `translation:${role}`;
    if (sourceLanguage === targetLanguage) {
      // Normally refused by the controller; reachable only for a record already in this state
      // (e.g. restored). Nothing is interpreted, so say so instead of reporting a green path.
      this.health.set(key, { id: key, label, configured: true, state: 'degraded', detail: 'Same language on both sides; nothing is interpreted. Use direct mode.' });
      this.resourceGap(key, `${label} inactive: both sides use the same language, so this direction is not interpreted.`, participant.id);
      return;
    }
    if (!this.providers.capabilities.translation) {
      this.health.set(key, { id: key, label, configured: false, state: 'unconfigured' });
      this.resourceGap(key, `${label} not configured; this direction is not translated.`, participant.id);
      return;
    }
    const slot = this.newSlot<TranslationConnection>('translation', role, participant.id, record.modeEpoch);
    this.translators.set(role, slot);
    await this.connectSlot(slot, label, cb => this.providers.connectTranslation({ sourceLanguage, targetLanguage, sourceRole: role, participantId: participant.id, modeEpoch: slot.epoch }, cb));
  }

  private async closeVoice(): Promise<void> {
    const slot = this.voice;
    this.voice = null;
    this.health.delete('voice');
    this.closeResourceGap('voice');
    await this.closeSlot(slot);
  }

  private async closeTranslator(role: SourceRole): Promise<void> {
    const slot = this.translators.get(role);
    this.translators.delete(role);
    this.health.delete(`translation:${role}`);
    this.closeResourceGap(`translation:${role}`);
    await this.closeSlot(slot);
  }

  private async closeStt(role: SourceRole): Promise<void> {
    const slot = this.stt.get(role);
    this.stt.delete(role);
    this.health.delete(`stt:${role}`);
    this.closeResourceGap(`stt:${role}`);
    await this.closeSlot(slot);
  }

  private async reconcile(): Promise<void> {
    const record = this.record();
    if (!record || record.status !== 'active' || this.ended) return;
    const connected = (role: SourceRole): boolean => this.store.participantFor(this.sessionId, role)?.connected === true;
    // The human is not part of the AI conversation, so their microphone is not transcribed there.
    const wantsStt = (role: SourceRole): boolean => connected(role) && (role === 'guest' || record.mode !== 'ai');
    // Tear down anything not allowed in the current mode or whose epoch is stale.
    if (this.voice && (record.mode !== 'ai' || !connected('guest') || this.voice.epoch !== record.modeEpoch)) await this.closeVoice();
    else if (!this.voice && (record.mode !== 'ai' || !connected('guest'))) { this.health.delete('voice'); this.closeResourceGap('voice'); }
    for (const role of ['guest', 'human'] as const) {
      const translator = this.translators.get(role);
      if (translator && (record.mode !== 'translated' || !connected(role) || translator.epoch !== record.modeEpoch)) await this.closeTranslator(role);
      else if (!translator && (record.mode !== 'translated' || !connected(role))) { this.health.delete(`translation:${role}`); this.closeResourceGap(`translation:${role}`); }
      if (!wantsStt(role) && (this.stt.has(role) || this.resourceGaps.has(`stt:${role}`) || this.health.has(`stt:${role}`))) await this.closeStt(role);
    }
    // Independent paths must create their slots before waiting on another provider's setup.
    // A slow original transcriber must not delay the voice or either translation direction.
    const connections: Promise<void>[] = [];
    for (const role of ['guest', 'human'] as const) if (wantsStt(role)) connections.push(this.ensureStt(role));
    if (record.mode === 'ai') connections.push(this.ensureVoice());
    if (record.mode === 'translated') for (const role of ['guest', 'human'] as const) if (connected(role)) connections.push(this.ensureTranslator(role));
    const results = await Promise.allSettled(connections);
    if (results.some(result => result.status === 'rejected')) this.warn('A provider setup did not complete cleanly.');
    this.sink.snapshotChanged(this.sessionId);
  }

  // ---- lifecycle commands -----------------------------------------------------------------

  /** A (re)join is an explicit lifecycle action: failed provider paths get a fresh reconnect budget. */
  participantJoined(): Promise<void> { this.retryAttempts.clear(); return this.enqueue(() => this.reconcile()); }
  participantLeft(): Promise<void> { return this.enqueue(() => this.reconcile()); }

  /**
   * Manual mode transition. The epoch is incremented synchronously so in-flight output is
   * stale immediately; resource teardown/setup is serialised afterwards.
   */
  setMode(mode: ConversationMode, actor: EventActor): Promise<void> {
    const record = this.record();
    if (!record || record.status !== 'active' || this.ended) return Promise.resolve();
    this.retryAttempts.clear();
    if (record.mode === mode) return this.enqueue(() => this.reconcile());
    try { this.voice?.conn?.interrupt(); } catch { /* ignore */ }
    for (const slot of this.translators.values()) { try { slot.conn?.interrupt(); } catch { /* ignore */ } }
    // Lookups belong to the AI conversation epoch being left: none may answer afterwards.
    this.dropLookups(() => true, 'mode_change');
    this.clearMissedVadTimer();
    const epoch = this.store.changeMode(this.sessionId, mode, actor);
    this.supervisorPending = null;
    this.replyOwed = false;
    this.sink.stopped(this.sessionId, epoch);
    return this.enqueue(() => this.reconcile());
  }

  /**
   * Stop-speaking: clears generation/playback without ending incoming transcription. Scoped to
   * the caller's own playback (guest: Arbio Station + human→guest translation; human: guest→human
   * translation). Only the operator (or system) stops every recipient.
   */
  stop(actor: EventActor): void {
    const record = this.record();
    if (!record || record.status !== 'active') return;
    const recipients: SourceRole[] = actor === 'guest' ? ['guest'] : actor === 'human' ? ['human'] : ['guest', 'human'];
    const now = this.now();
    // Repeated stops from the same actor within the throttle window are coalesced.
    const throttleKey = recipients.join('+');
    if (now - (this.lastStopAt.get(throttleKey) ?? -Infinity) < LIMITS.stopThrottleMs) return;
    this.lastStopAt.set(throttleKey, now);

    const slots: Slot<{ interrupt(): void }>[] = [];
    for (const recipient of recipients) {
      if (recipient === 'guest' && this.voice) slots.push(this.voice);
      const translator = this.translators.get(other(recipient));
      if (translator) slots.push(translator);
    }
    for (const slot of slots) {
      // Interrupt first: a provider that flushes its in-flight turn synchronously updates the
      // still-open partial instead of creating a duplicate item.
      try { slot.conn?.interrupt(); } catch { /* ignore */ }
      // Halt the interrupted stream: trailing audio is dropped however late it drains (finding 1).
      slot.haltStartedAt = now;
      slot.haltUntil = now + LIMITS.stopSuppressMs;
      delete slot.haltEndsOnAnyNewItem;
    }
    // A stopped AI turn must not resume speaking because its pending lookup answered later.
    if (recipients.includes('guest')) {
      this.dropLookups(() => true, 'stopped');
      this.clearMissedVadTimer();
    }
    this.interruptOutputs(recipients, slots, false);
    this.log('stop_speaking', actor, { scope: throttleKey });
    this.sink.stopped(this.sessionId, record.modeEpoch, recipients);
  }

  /**
   * Provider-detected barge-in (e.g. Gemini `serverContent.interrupted`). The provider has already
   * stopped that turn, so it is not interrupted again. Queued recipient playback is cleared, the
   * turn is recorded as interrupted (attributed to the provider) and the interrupted turn's
   * trailing audio is halted like a participant stop. Because the provider marks the turn
   * boundary itself, the first new output item ends the halt immediately (no minimum window), so
   * the answer to the barge-in is not swallowed; `stopHaltMaxMs` still bounds the halt.
   */
  private providerInterrupted(slot: Slot<unknown>): void {
    const record = this.record();
    if (!record || record.status !== 'active' || slot.epoch !== record.modeEpoch) return;
    const recipient: SourceRole = slot.kind === 'voice' ? 'guest' : other(slot.role);
    const now = this.now();
    slot.haltStartedAt = now;
    slot.haltUntil = now + LIMITS.stopSuppressMs;
    slot.haltEndsOnAnyNewItem = true;
    // Lookups requested by the interrupted turn are obsolete; the model may request again.
    if (slot.kind === 'voice') this.dropLookups(lookup => lookup.slot === slot, 'interrupted');
    this.interruptOutputs([recipient], [slot], true);
    this.log('provider_interrupted', 'provider', { slot: slot.key });
    this.sink.stopped(this.sessionId, record.modeEpoch, [recipient]);
  }

  private clearHalt(slot: Slot<unknown>): void {
    delete slot.haltStartedAt;
    delete slot.haltUntil;
    delete slot.haltEndsOnAnyNewItem;
  }

  /** Marks generated output for `recipients` interrupted and suppresses any further audio for it. */
  private interruptOutputs(recipients: SourceRole[], slots: Slot<unknown>[], onlySlotPartials: boolean): void {
    const record = this.record();
    if (!record || record.status !== 'active') return;
    for (const [cancel, recipient] of this.protectedSpeeches) if (recipients.includes(recipient)) cancel();
    const affected = (item: { kind: string; recipient?: string }): boolean =>
      (item.kind === 'assistant' || item.kind === 'translation') && recipients.includes(item.recipient as SourceRole);
    const gens = new Set(slots.map(slot => `${slot.gen}:`));
    for (const [key, itemId] of [...this.partials]) {
      if (onlySlotPartials && ![...gens].some(prefix => key.startsWith(prefix))) continue;
      const item = this.store.getItem(this.sessionId, itemId);
      if (item && affected(item)) {
        this.suppressedItems.add(itemId);
        this.store.updatePartial(this.sessionId, itemId, { text: item.text, final: true, delivery: 'interrupted' });
        this.partials.delete(key);
      }
    }
    for (const slot of slots) {
      if (slot.protectedOutput) { slot.protectedOutput.blocked = true; slot.protectedOutput.denied = false; slot.protectedOutput.audio = []; }
      // No further audio may be labelled with the slot's latest item. Its delivery is not
      // rewritten here: in-flight items were handled above, and a final item's real playback
      // outcome is reported by the recipient client (or by the provider's interrupted flush).
      const itemId = this.slotItems.get(slot.gen);
      if (itemId) this.suppressedItems.add(itemId);
      // Audio of a later turn must not be attributed to the interrupted item.
      this.slotItems.delete(slot.gen);
    }
    for (const item of record.transcript.slice(-200)) {
      if (affected(item) && (item.delivery === 'generated' || item.delivery === 'queued')) this.suppressedItems.add(item.id);
    }
    if (this.suppressedItems.size > 1_000) {
      const keep = [...this.suppressedItems].slice(-500);
      this.suppressedItems.clear();
      for (const id of keep) this.suppressedItems.add(id);
    }
  }

  /** Idempotent, bounded cleanup of every provider stream. */
  end(actor: EventActor, reason: string): Promise<void> { return this.teardown(true, actor, reason); }

  /** Server shutdown: release every provider stream but leave the session resumable. */
  suspend(): Promise<void> { return this.teardown(false, 'system', 'server shutdown'); }

  private teardown(finalise: boolean, actor: EventActor, reason: string): Promise<void> {
    if (this.endPromise) return this.endPromise;
    this.ended = true;
    for (const cancel of this.protectedSpeeches.keys()) cancel();
    this.supervisorPending = null;
    this.replyOwed = false;
    this.clearMissedVadTimer();
    this.dropLookups(() => true, 'shutdown');
    this.lookupBudgets.clear();
    this.providedSources.clear();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    const slots = [this.voice, ...this.stt.values(), ...this.translators.values()];
    this.voice = null;
    this.stt.clear();
    this.translators.clear();
    this.endPromise = (async () => {
      await Promise.all(slots.map(slot => this.closeSlotOnEnd(slot)));
      if (this.record()?.status === 'active') {
        if (finalise) this.store.end(this.sessionId, actor, reason);
        else for (const role of ['guest', 'human', 'operator'] as const) this.store.leave(this.sessionId, role);
      }
      this.health.clear();
      // On suspend the session stays active: tracked resource gaps end with this process (the
      // store records the restart gap on load), so none is left open without an owner.
      const tracked = new Set(this.resourceGaps.values());
      if (tracked.size > 0) this.store.closeGaps(this.sessionId, gap => tracked.has(gap.id));
      this.resourceGaps.clear();
      this.sink.snapshotChanged(this.sessionId);
    })();
    return this.endPromise;
  }

  private async closeSlotOnEnd(slot: Slot<{ close(): Promise<void>; interrupt?: () => void }> | null): Promise<void> {
    if (!slot) return;
    const record = this.record();
    if (record?.status === 'active') this.finalizePartialsUnsafe(slot.gen, slot.kind !== 'stt');
    slot.closed = true;
    const conn = slot.conn;
    slot.conn = null;
    if (!conn) return;
    try { conn.interrupt?.(); } catch { /* ignore */ }
    try { await withTimeout(conn.close(), LIMITS.providerCloseTimeoutMs, 'close'); } catch { this.warn(`Provider ${slot.kind} close did not finish cleanly.`); }
  }

  private finalizePartials(gen: number, interrupted: boolean): void {
    const record = this.record();
    if (!record || record.status !== 'active') return;
    this.finalizePartialsUnsafe(gen, interrupted);
  }

  private finalizePartialsUnsafe(gen: number, interrupted: boolean): void {
    for (const [key, itemId] of [...this.partials]) {
      if (!key.startsWith(`${gen}:`)) continue;
      this.partials.delete(key);
      const item = this.store.getItem(this.sessionId, itemId);
      if (!item) continue;
      this.store.updatePartial(this.sessionId, itemId, { text: item.text, final: true, delivery: interrupted ? 'interrupted' : item.delivery });
    }
  }

  // ---- inbound client media ---------------------------------------------------------------

  /** Called when a participant (re)connects: a new client stream generation restarts sequences. */
  resetInputStream(role: SourceRole): void {
    this.audioState.delete(role);
    this.log('input_stream_started', role);
  }

  handleAudio(role: SourceRole, frame: ClientAudioFrame): AudioRejection | null {
    const record = this.record();
    if (!record || record.status !== 'active' || this.ended) return 'session_ended';
    const participant = this.store.participantFor(this.sessionId, role);
    if (!participant?.connected) return 'not_joined';
    if (participant.muted) return 'muted';
    if (frame.modeEpoch > record.modeEpoch) return 'invalid_epoch';
    if (frame.modeEpoch < record.modeEpoch) return 'stale_epoch';
    if (frame.pcm.length === 0 || frame.pcm.length % 4 !== 0 || !BASE64.test(frame.pcm)) return 'invalid_audio';
    const bytes = Buffer.from(frame.pcm, 'base64');
    if (bytes.length === 0 || bytes.length % 2 !== 0 || bytes.length > LIMITS.maxFrameBytes) return 'invalid_audio';

    const now = this.now();
    let state = this.audioState.get(role);
    if (!state || state.epoch !== frame.modeEpoch) {
      state = { epoch: frame.modeEpoch, last: -1, windowStart: now, bytes: 0, frames: 0 };
      this.audioState.set(role, state);
    }
    if (frame.sequence <= state.last) return 'stale_sequence';
    if (now - state.windowStart >= 1000) { state.windowStart = now; state.bytes = 0; state.frames = 0; }
    if (state.frames + 1 > LIMITS.maxAudioFramesPerSecond || state.bytes + bytes.length > LIMITS.maxAudioBytesPerSecond) {
      state.rateGapId ??= this.store.openGap(this.sessionId, 'Audio input exceeded rate bound; frames were dropped.', participant.id, { noisy: true }).id;
      state.last = frame.sequence;
      return 'rate_limited';
    }
    if (state.rateGapId) {
      const gapId = state.rateGapId;
      delete state.rateGapId;
      this.store.closeGaps(this.sessionId, g => g.id === gapId);
    }
    if (state.last >= 0 && frame.sequence > state.last + 1) {
      const missing = frame.sequence - state.last - 1;
      this.store.logEvent(this.sessionId, 'audio_frames_missing', role, { participantId: participant.id, missing });
      // Gap markers are throttled per participant so crafted sequence jumps cannot flood the record.
      if (missing >= 5 && now - (this.lastMissingGapAt.get(role) ?? -Infinity) >= LIMITS.noisyGapIntervalMs) {
        this.lastMissingGapAt.set(role, now);
        const gap = this.store.openGap(this.sessionId, `Audio frames missing (${missing}); speech in this interval may be lost.`, participant.id, { noisy: true });
        this.store.closeGaps(this.sessionId, g => g.id === gap.id);
      }
    }
    state.last = frame.sequence;
    state.frames += 1;
    state.bytes += bytes.length;

    if (record.mode === 'ai' && role === 'human') return 'not_in_conversation';
    const input: AudioInput = {
      pcm: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), sampleRate: frame.sampleRate,
      sequence: frame.sequence, modeEpoch: frame.modeEpoch, participantId: participant.id, role
    };
    this.store.touch(this.sessionId);
    let routed = this.send(this.stt.get(role), input, 'stt');
    if (record.mode === 'ai') routed = this.send(this.voice, input, 'voice') || routed;
    if (record.mode === 'translated') routed = this.send(this.translators.get(role), input, 'translation') || routed;
    // Counts frames that actually reached at least one provider stream (not merely admitted).
    if (routed) this.stats.audioFramesRouted += 1;
    return null;
  }

  /** Returns true when the frame was handed to the provider connection. */
  private send(slot: Slot<{ sendAudio(frame: AudioInput): void }> | null | undefined, input: AudioInput, kind: SlotKind): boolean {
    if (!slot || !this.isLive(slot) || (kind !== 'stt' && slot.epoch !== input.modeEpoch)) {
      // Covers the window before slot creation, including asynchronous teardown and retries.
      // Existing connection-success/close handling owns this same bounded resource-gap key.
      const key = kind === 'voice' ? 'voice' : `${kind}:${input.role}`;
      const label = kind === 'voice' ? 'Arbio Station voice' : kind === 'stt' ? `Original transcription (${LABEL[input.role]})` : `Translation ${LABEL[input.role]}→${LABEL[other(input.role)]}`;
      this.resourceGap(key, `${label} is not connected; speech in this interval was not processed.`, input.participantId);
      return false;
    }
    if (!slot.conn) {
      // Still connecting (initial join, mode change, rejoin or reconnect): this speech is not
      // processed. One bounded gap per connect attempt, closed when the attempt resolves.
      this.connectingGap(slot, input.participantId);
      return false;
    }
    // Original STT is a continuous connection across conversation modes. Its tracker
    // keeps its connection epoch, while client admission above validates current authority.
    const providerInput = slot.kind === 'stt' ? { ...input, modeEpoch: slot.epoch } : input;
    try { slot.conn.sendAudio(providerInput); return true; } catch { this.onProviderError(slot, { code: 'send_failed', message: 'Provider rejected audio.' }); return false; }
  }

  private connectingGapKey(slot: Slot<unknown>): string { return `connecting:${slot.gen}`; }

  private connectingGap(slot: Slot<unknown>, participantId: string): void {
    const key = this.connectingGapKey(slot);
    if (this.resourceGaps.has(key)) return;
    const label = this.health.get(slot.key)?.label ?? slot.key;
    this.resourceGap(key, `${label} still connecting; speech in this interval was not processed.`, participantId);
  }

  /** Typed text: always recorded as an original; Arbio Station answers only in AI mode. */
  handleText(role: SourceRole, text: string, language: Language): 'session_ended' | 'not_joined' | 'not_in_conversation' | 'rate_limited' | 'storage_limited' | null {
    const record = this.record();
    if (!record || record.status !== 'active' || this.ended) return 'session_ended';
    const participant = this.store.participantFor(this.sessionId, role);
    if (!participant?.connected) return 'not_joined';
    if (record.mode === 'ai' && role !== 'guest') return 'not_in_conversation';
    // Per-participant typed-text budget (count and characters per window).
    const now = this.now();
    let window = this.textWindows.get(role);
    if (!window || now - window.start >= LIMITS.textWindowMs) {
      window = { start: now, count: 0, chars: 0 };
      this.textWindows.set(role, window);
    }
    if (window.count + 1 > LIMITS.maxTextMessagesPerWindow || window.chars + text.length > LIMITS.maxTextCharsPerWindow) return 'rate_limited';
    window.count += 1;
    window.chars += text.length;
    text = this.guardText(text);
    const item = this.store.appendTranscript(this.sessionId, {
      participantId: participant.id, role, kind: 'original', language, text, sourceIds: [], delivery: 'received',
      provider: 'typed', modeEpoch: record.modeEpoch, final: true
    });
    if (!item) return 'storage_limited';
    this.emitSpeechTrace(item);
    this.clearMissedVadTimer();
    let reply = false;
    if (record.mode === 'ai') {
      const voice = this.voice;
      if (voice?.conn && this.isLive(voice)) {
        // A typed guest turn starts a fresh provider generation, which invalidates calls of the
        // turn it replaces. Drop them first (no response, no source linkage) so a late
        // repository result is never recorded as answered; calls the new turn issues arrive
        // after this and are served normally.
        this.dropLookups(lookup => lookup.slot === voice, 'typed_turn');
        try { voice.conn.sendText(text); } catch { this.onProviderError(voice, { code: 'send_failed', message: 'Voice rejected text.' }); reply = true; }
      } else {
        reply = true;
      }
    }
    if (role === 'guest') this.requestGuidance({ role, text, triggerItemId: item.id, reply });
    return null;
  }

  // ---- provider output --------------------------------------------------------------------

  private onProviderTranscript(slot: Slot<unknown>, raw: unknown): void {
    if (!this.isLive(slot)) { this.stats.staleOutputsDropped += 1; return; }
    const parsed = providerItemSchema.safeParse(raw);
    if (!parsed.success) return;
    const item = parsed.data;
    const record = this.record();
    if (!record || record.status !== 'active') return;
    const participant = this.store.participantFor(this.sessionId, slot.role);
    const languageResult = languageSchema.safeParse(item.language);
    const generated = slot.kind !== 'stt' && item.kind !== 'original';
    if (generated && (item.modeEpoch !== slot.epoch || slot.epoch !== record.modeEpoch)) { this.stats.staleOutputsDropped += 1; return; }

    if (generated && (item.kind === 'assistant' || item.kind === 'translation') && this.context.guardModelText) {
      const state = slot.protectedOutput ??= { text: '', final: false, blocked: false, bytes: 0, audio: [] };
      // Providers normally send cumulative captions; also handle delta-only chunks.
      state.text = item.text.startsWith(state.text) ? item.text : state.text + item.text;
      state.final = item.final;
      if (state.text.length > LIMITS.maxTextLength || this.guardText(state.text) !== state.text) this.blockProtectedOutput(slot);
      state.text = state.text.slice(0, LIMITS.maxTextLength);
    }
    let entry: NewTranscriptItem;
    // Model output and recognised speech pass the code guard before they reach the transcript.
    const common = { text: this.guardText(generated ? slot.protectedOutput?.text ?? item.text : item.text), final: item.final, sourceIds: [] as string[], provider: safe(item.provider ?? slot.kind, 80) };
    if (slot.kind === 'stt' || (slot.kind === 'voice' && item.kind === 'original')) {
      if (item.kind !== 'original') return;
      if (slot.kind === 'voice' && this.stt.get('guest')?.conn) return; // dedicated STT is authoritative
      entry = {
        ...common, participantId: participant?.id ?? slot.participantId, role: slot.role, kind: 'original',
        language: languageResult.success ? languageResult.data : (participant?.language ?? record.language),
        delivery: 'received', modeEpoch: record.modeEpoch
      };
    } else if (slot.kind === 'voice' && item.kind === 'assistant') {
      if (record.mode !== 'ai') { this.stats.staleOutputsDropped += 1; return; }
      this.noteVoiceActivity();
      entry = {
        ...common, participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: languageResult.success ? languageResult.data : record.language,
        // Source linkage only to evidence this runtime delivered to this same connection.
        sourceIds: this.linkableSourceIds(slot.gen, item.sourceIds),
        delivery: 'generated', recipient: 'guest', modeEpoch: slot.epoch
      };
    } else if (slot.kind === 'translation' && item.kind === 'translation') {
      if (record.mode !== 'translated') { this.stats.staleOutputsDropped += 1; return; }
      const target = other(slot.role);
      entry = {
        ...common, participantId: participant?.id ?? slot.participantId, role: slot.role, kind: 'translation',
        language: target === 'guest' ? record.language : record.humanLanguage, delivery: 'generated', recipient: target, modeEpoch: slot.epoch
      };
    } else if (item.kind === 'notice') {
      entry = { ...common, participantId: 'system', role: 'system', kind: 'notice', language: 'en', delivery: 'generated', recipient: 'operator', modeEpoch: record.modeEpoch };
    } else {
      return;
    }
    if (item.startMs !== undefined) entry.startMs = item.startMs;
    if (item.endMs !== undefined) entry.endMs = item.endMs;
    const output = entry.kind === 'assistant' || entry.kind === 'translation';
    // A provider may only weaken a delivery claim (its own interrupted flush), never strengthen it.
    const providerInterrupted = output && (item.delivery === 'interrupted' || slot.protectedOutput?.blocked === true);
    if (providerInterrupted) entry.delivery = 'interrupted';

    const key = `${slot.gen}:${entry.kind}:${entry.role}`;
    const openId = this.partials.get(key);
    let committedId: string | undefined;
    let finalTranscriptItem: TranscriptItem | undefined;
    if (openId) {
      const patch: { text: string; final: boolean; endMs?: number; delivery?: TranscriptItem['delivery'] } = { text: entry.text, final: entry.final };
      if (entry.endMs !== undefined) patch.endMs = entry.endMs;
      if (providerInterrupted) patch.delivery = 'interrupted';
      if (entry.sourceIds.length > 0) {
        // The store's partial patch carries no source IDs: merge them (already restricted to
        // delivered evidence and bounded) into the still-open item before the patch commits it.
        const open = this.store.getItem(this.sessionId, openId);
        if (open && !open.final && !open.supersededBy) {
          const merged = [...new Set([...open.sourceIds, ...entry.sourceIds])].slice(0, LIMITS.maxSourceIdsPerItem);
          if (merged.length !== open.sourceIds.length) open.sourceIds = merged;
        }
      }
      const updated = this.store.updatePartial(this.sessionId, openId, patch);
      if (entry.final || !updated) this.partials.delete(key);
      committedId = updated?.id;
      if (updated && entry.final) finalTranscriptItem = updated;
    } else {
      const created = this.store.appendTranscript(this.sessionId, entry);
      if (created && !entry.final) this.partials.set(key, created.id);
      committedId = created?.id;
      if (created && entry.final) finalTranscriptItem = created;
      // A provider's own "interrupted" flush belongs to the stopped turn and never ends a halt.
      if (created && output && !providerInterrupted && slot.haltStartedAt !== undefined) {
        // A new output item ends a participant-stop halt only once the minimum window has passed;
        // one that starts inside it is treated as the interrupted turn's own trailing output.
        // After a provider barge-in the provider already closed the turn, so it ends at once.
        if (slot.haltEndsOnAnyNewItem || this.now() - slot.haltStartedAt >= LIMITS.stopSuppressMs) this.clearHalt(slot);
        else this.suppressedItems.add(created.id);
      }
    }
    if (output && slot.protectedOutput?.blocked) {
      entry.delivery = 'interrupted';
      if (committedId) {
        this.suppressedItems.add(committedId);
        this.store.setDelivery(this.sessionId, committedId, 'interrupted', 'system');
      }
    }
    if (finalTranscriptItem) this.emitSpeechTrace(finalTranscriptItem);
    if (committedId && providerInterrupted) {
      // The interrupted turn is over: later audio must not be labelled (and dropped) as part of it.
      this.suppressedItems.add(committedId);
      // A newer, live item keeps its mapping; a mapping to suppressed output is dropped.
      const mapped = this.slotItems.get(slot.gen);
      if (mapped !== undefined && this.suppressedItems.has(mapped)) this.slotItems.delete(slot.gen);
    } else if (committedId && output) this.slotItems.set(slot.gen, committedId);
    if (output && slot.kind === 'translation' && entry.final && this.context.guardModelText && item.delivery !== 'interrupted') {
      const denied = slot.protectedOutput?.blocked;
      delete slot.protectedOutput;
      if (!denied) void this.speakGuardedLine(entry.text, entry.recipient as SourceRole, slot.epoch);
    }
    if (entry.final && entry.kind === 'original' && entry.role === 'guest' && committedId && entry.text.trim()) {
      this.requestGuidance({ role: 'guest', text: entry.text, triggerItemId: committedId, reply: false });
      if (record.mode === 'ai' && entry.provider === 'gradium-stt') {
        this.scheduleMissedVadRescue(entry.text, record.modeEpoch);
      }
    }
  }

  private clearMissedVadTimer(): void {
    if (this.missedVadTimer !== null) {
      clearTimeout(this.missedVadTimer);
      this.missedVadTimer = null;
    }
  }

  private noteVoiceActivity(): void {
    this.lastVoiceActivityAt = this.now();
    this.clearMissedVadTimer();
  }

  /**
   * If live Gradium STT commits a substantive guest utterance while Gemini Live's audio VAD
   * failed to detect/answer it within 2.2s, nudge Gemini Live with the transcribed text so
   * the guest never sits in silence or has to ask a second time.
   */
  private scheduleMissedVadRescue(rawText: string, epoch: number): void {
    this.clearMissedVadTimer();
    const cleaned = rawText.replace(/\s+/g, ' ').trim();
    if (cleaned.split(/\s+/).length < 2) return;
    if (/^(?:ok|okay|thanks|thank\s+you|danke|vielen\s+dank|merci|cool|got\s+it|alright|alles\s+klar|bye|goodbye|tschüss)[.!?]*$/i.test(cleaned)) {
      return;
    }
    const committedAt = this.now();
    this.missedVadTimer = setTimeout(() => {
      this.missedVadTimer = null;
      if (this.ended) return;
      const current = this.record();
      const voice = this.voice;
      if (!current || current.status !== 'active' || current.mode !== 'ai' || current.modeEpoch !== epoch) return;
      if (!voice?.conn || !this.isLive(voice)) return;
      if (this.lastVoiceActivityAt >= committedAt) return;
      if (this.lookups.size > 0 || this.toolCalls.size > 0) return;
      this.noteVoiceActivity();
      try {
        voice.conn.sendText(cleaned);
      } catch {
        this.onProviderError(voice, { code: 'send_failed', message: 'Voice rejected rescue text.' });
      }
    }, 2_200);
    this.missedVadTimer.unref?.();
  }

  private onProviderAudio(slot: Slot<unknown>, audio: { pcm: Uint8Array; sampleRate: number; modeEpoch: number; recipient: SourceRole; source: 'arbio-station' | 'translation'; itemId?: string }): void {
    const record = this.record();
    if (!this.isLive(slot) || !record || record.status !== 'active') { this.stats.staleOutputsDropped += 1; return; }
    if (slot.kind === 'stt') return;
    if (audio.modeEpoch !== slot.epoch || slot.epoch !== record.modeEpoch) { this.stats.staleOutputsDropped += 1; return; }
    if (!(audio.pcm instanceof Uint8Array) || audio.pcm.byteLength === 0 || audio.pcm.byteLength > 512_000) return;
    if (![16000, 24000, 48000].includes(audio.sampleRate)) return;
    let recipient: SourceRole;
    let source: 'arbio-station' | 'translation';
    if (slot.kind === 'voice') {
      if (record.mode !== 'ai' || audio.recipient !== 'guest') return;
      this.noteVoiceActivity();
      recipient = 'guest'; source = 'arbio-station';
    } else {
      if (record.mode !== 'translated' || audio.recipient !== other(slot.role)) return;
      recipient = other(slot.role); source = 'translation';
    }
    // Native duplex translation has no per-utterance PCM boundary. Speak only guarded
    // final text using a separate speech connection; never release its original PCM.
    if (this.context.guardModelText && slot.kind === 'translation') return;
    if (this.context.guardModelText) {
      const state = slot.protectedOutput ??= { text: '', final: false, blocked: false, bytes: 0, audio: [] };
      if (state.blocked) return;
      state.bytes += audio.pcm.byteLength;
      // Fail closed on an absent boundary or unbounded utterance.
      if (state.bytes > 8_000_000) { this.blockProtectedOutput(slot); return; }
      state.audio.push({ ...audio, pcm: audio.pcm.slice(), recipient, source });
      return;
    }
    this.forwardProviderAudio(slot, { ...audio, recipient, source });
  }

  private forwardProviderAudio(slot: Slot<unknown>, audio: OutboundAudio): void {
    const record = this.record();
    if (!this.isLive(slot) || !record || record.status !== 'active' || record.modeEpoch !== audio.modeEpoch) return;
    const { recipient, source } = audio;
    if (slot.haltStartedAt !== undefined && slot.haltUntil !== undefined) {
      const now = this.now();
      if (now < slot.haltUntil && now - slot.haltStartedAt < LIMITS.stopHaltMaxMs) {
        // Still the interrupted stream: contiguous trailing audio keeps the halt alive.
        slot.haltUntil = now + LIMITS.stopSuppressMs;
        this.stats.haltedAudioDropped += 1;
        return;
      }
      // A pause after the stop (or the hard bound) means this is a new turn.
      this.clearHalt(slot);
    }
    // Provider item IDs are not trusted; label audio with our own transcript item for playback claims.
    const itemId = this.slotItems.get(slot.gen);
    if (itemId && this.suppressedItems.has(itemId)) return;
    const out: OutboundAudio = { pcm: audio.pcm, sampleRate: audio.sampleRate, modeEpoch: record.modeEpoch, recipient, source };
    if (itemId) {
      out.itemId = itemId;
      if (!this.queuedItems.has(itemId)) {
        this.queuedItems.add(itemId);
        if (this.queuedItems.size > 1_000) this.queuedItems.clear();
        this.store.setDelivery(this.sessionId, itemId, 'queued', 'system');
      }
    }
    this.stats.outboundAudio += 1;
    this.sink.audio(this.sessionId, out);
  }

  private blockProtectedOutput(slot: Slot<unknown>): void {
    const state = slot.protectedOutput;
    if (!state || state.blocked) return;
    state.blocked = true;
    state.denied = true;
    state.audio = [];
    const recipient = slot.kind === 'voice' ? 'guest' : other(slot.role);
    this.sink.stopped(this.sessionId, slot.epoch, [recipient]);
    try { (slot.conn as VoiceConnection | null)?.interrupt(); } catch { /* PCM remains blocked */ }
    if (slot.kind === 'translation') {
      this.store.appendTranscript(this.sessionId, {
        participantId: 'arbio-station', role: 'arbio-station', kind: 'translation', language: 'en', text: CODE_WITHHELD_LINE,
        sourceIds: [], delivery: 'generated', recipient, provider: 'code-guard', modeEpoch: slot.epoch, final: true,
      });
      void this.speakGuardedLine(CODE_WITHHELD_LINE, recipient, slot.epoch);
    }
  }

  private completeProtectedOutput(slot: Slot<unknown>): void {
    if (!this.isLive(slot)) return;
    const state = slot.protectedOutput;
    if (!state) return;
    delete slot.protectedOutput;
    if (!state.blocked && state.final && state.text.trim()) {
      for (const audio of state.audio) this.forwardProviderAudio(slot, audio);
    } else if (slot.kind === 'voice' && (state.denied || (!state.blocked && state.audio.length))) {
      // Only this safe text is sent to the replacement speaker, never rejected PCM.
      this.stationLine(CODE_WITHHELD_LINE);
    }
  }

  private async speakGuardedLine(line: string, recipient: SourceRole, epoch: number): Promise<void> {
    const record = this.record();
    if (this.ended || !record || record.status !== 'active' || record.modeEpoch !== epoch) return;
    // A newer translated line replaces any still-generating speech for this recipient.
    for (const [cancel, target] of this.protectedSpeeches) if (target === recipient) cancel();
    const safeLine = this.guardText(line);
    let text = '';
    let final = false;
    let rejected = false;
    let bytes = 0;
    const audio: OutboundAudio[] = [];
    let connection: VoiceConnection | undefined;
    let finished = false;
    const finish = () => { finished = true; clearTimeout(timer); this.protectedSpeeches.delete(finish); void connection?.close().catch(() => undefined); };
    this.protectedSpeeches.set(finish, recipient);
    const timer = setTimeout(finish, 30_000);
    timer.unref?.();
    try {
      connection = await this.providers.connectVoice(recipient === 'guest' ? record.language : record.humanLanguage, epoch, {
        onTranscript: item => {
          if (item.kind !== 'assistant' || finished) return;
          text = item.text.startsWith(text) ? item.text : text + item.text;
          final = item.final;
          if (this.guardText(text) !== text) { rejected = true; audio.length = 0; }
        },
        onAudio: frame => {
          if (finished || rejected || !(frame.pcm instanceof Uint8Array) || frame.modeEpoch !== epoch || ![16000, 24000, 48000].includes(frame.sampleRate)) return;
          bytes += frame.pcm.byteLength;
          if (bytes > 8_000_000) { rejected = true; audio.length = 0; return; }
          audio.push({ ...frame, pcm: frame.pcm.slice(), recipient, source: 'translation' });
        },
        onOutputComplete: () => {
          const current = this.record();
          if (!finished && !rejected && final && text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase() === safeLine.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase() && current?.status === 'active' && current.modeEpoch === epoch && current.mode === 'translated') {
            for (const frame of audio) this.sink.audio(this.sessionId, frame);
          }
          finish();
        },
        onHealth: () => undefined,
        onError: () => finish(),
        onInterrupted: () => { rejected = true; audio.length = 0; },
      });
      if (finished) { await connection.close(); return; }
      if (connection.announce) connection.announce(safeLine, epoch);
      else connection.sendText(`Read this message verbatim: ${safeLine}`);
    } catch { finish(); this.warn('Guarded translation speech unavailable.'); }
  }

  private onProviderError(slot: Slot<unknown>, error: { code: string; message: string }): void {
    if (!this.isLive(slot)) return;
    const code = safe(String(error?.code ?? 'error'), 60);
    const current = this.health.get(slot.key);
    this.setHealth(slot.key, { id: slot.key, label: current?.label ?? slot.key, configured: true, state: 'degraded', detail: `Provider error: ${code}` });
    const reason = slot.kind === 'stt' ? `Original transcription (${LABEL[slot.role]}) error; transcript may be incomplete.`
      : slot.kind === 'translation' ? `Translation ${LABEL[slot.role]}→${LABEL[other(slot.role)]} error; this direction may be incomplete.`
        : 'Arbio Station voice error; guest speech may not be processed.';
    this.resourceGap(slot.key, reason, slot.kind === 'voice' ? undefined : slot.participantId);
    this.log('provider_error', 'provider', { slot: slot.key, code });
  }

  // ---- model-requested context lookup -----------------------------------------------------
  //
  // A real model-issued `get_house_context` call is answered from the session unit's approved
  // repository directly (no supervisor inference on this path). Each lookup is bound to its
  // voice slot generation and mode epoch; it answers only if that exact connection is still the
  // live AI voice of the same epoch. Mode change, stop, provider barge-in, cancellation, close,
  // rejoin and shutdown drop it without any response.

  /** A lookup may start/answer only on the current, connected AI voice of the same epoch. */
  private lookupCurrent(slot: Slot<VoiceConnection>, epoch: number): boolean {
    if (slot.kind === 'voice') this.noteVoiceActivity();
    if (this.ended || !this.isLive(slot) || !slot.conn) return false;
    const record = this.record();
    return record !== undefined && record.status === 'active' && record.mode === 'ai' && slot.epoch === epoch && record.modeEpoch === epoch;
  }

  private lookupBudget(gen: number): LookupBudget {
    let budget = this.lookupBudgets.get(gen);
    if (!budget) {
      budget = { windowStart: this.now(), inWindow: 0, total: 0, logged: 0, seen: new Set() };
      this.lookupBudgets.set(gen, budget);
    }
    return budget;
  }

  /** Model-influenced evidence is logged at most `maxLoggedPerConnection` times per connection. */
  private logLookup(gen: number, type: string, detail: Record<string, string | number | boolean>): void {
    const budget = this.lookupBudgets.get(gen);
    if (budget) {
      if (budget.logged >= CONTEXT_LOOKUP.maxLoggedPerConnection) return;
      budget.logged += 1;
    }
    this.log(type, 'provider', detail);
  }

  private onContextRequest(slot: Slot<VoiceConnection>, raw: unknown): void {
    if (!this.lookupCurrent(slot, slot.epoch)) { this.stats.contextLookupsDropped += 1; return; }
    const budget = this.lookupBudget(slot.gen);
    const request = contextRequestSchema.safeParse(raw);
    // Without a valid real call ID there is nothing to correlate a response with.
    if (!request.success) { this.stats.contextLookupsRejected += 1; this.logLookup(slot.gen, 'context_lookup_rejected', { reason: 'invalid_request' }); return; }
    const { id } = request.data;
    const key = `${slot.gen}:${id}`;
    if (budget.seen.has(id) || this.lookups.has(key)) {
      this.stats.contextLookupsRejected += 1;
      this.logLookup(slot.gen, 'context_lookup_rejected', { reason: 'duplicate_id' });
      return;
    }
    budget.seen.add(id);
    if (budget.seen.size > CONTEXT_LOOKUP.maxSeenIds) {
      const oldest = budget.seen.values().next();
      if (!oldest.done) budget.seen.delete(oldest.value);
    }
    const now = this.now();
    // A call arriving inside a participant stop's halt window belongs to the stopped turn and is
    // deliberately left unanswered: any response could make the stopped voice speak again. After
    // a provider barge-in the provider already closed that turn, so a new call is a new turn.
    if (slot.haltStartedAt !== undefined && !slot.haltEndsOnAnyNewItem && now - slot.haltStartedAt < LIMITS.stopSuppressMs) {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(slot.gen, 'context_lookup_dropped', { reason: 'stopped' });
      return;
    }
    budget.total += 1;
    const rawQueryPreview = typeof request.data.query === 'string' ? oneLine(request.data.query, 300) : '';
    if (budget.total > CONTEXT_LOOKUP.maxPerConnection) {
      // Hard per-connection bound: no repository work, but a correlatable call still gets a
      // terminal non-retryable answer so the model never waits on it.
      this.rejectLookup(slot, id, CONTEXT_MESSAGES.busy, 'connection_budget', now, rawQueryPreview);
      return;
    }
    const query = contextQuerySchema.safeParse(request.data.query);
    if (!query.success) { this.rejectLookup(slot, id, CONTEXT_MESSAGES.invalid, 'invalid_query', now, rawQueryPreview); return; }
    if (now - budget.windowStart >= CONTEXT_LOOKUP.windowMs) { budget.windowStart = now; budget.inWindow = 0; }
    let active = 0;
    for (const lookup of this.lookups.values()) if (lookup.slot === slot) active += 1;
    if (active >= CONTEXT_LOOKUP.maxActive) { this.rejectLookup(slot, id, CONTEXT_MESSAGES.busy, 'concurrency_limited', now, query.data); return; }
    if (budget.inWindow >= CONTEXT_LOOKUP.maxPerWindow) { this.rejectLookup(slot, id, CONTEXT_MESSAGES.busy, 'rate_limited', now, query.data); return; }
    budget.inWindow += 1;

    let abort: () => void = () => undefined;
    const aborted = new Promise<'aborted'>(resolve => { abort = () => resolve('aborted'); });
    const startedAt = new Date(now).toISOString();
    const lookup: ContextLookup = { key, id, query: query.data, startedAtMs: now, startedAt, slot, epoch: slot.epoch, abort: () => abort() };
    this.lookups.set(key, lookup);
    this.stats.contextLookupsStarted += 1;
    this.emitTrace({
      id: toolTraceId(id),
      sessionId: this.sessionId,
      stage: 'voice-tool',
      nodeName: 'get_house_context',
      status: 'running',
      startedAt,
      summary: 'Running get_house_context…',
      input: { query: query.data }
    });
    const task: Promise<void> = this.runLookup(lookup, query.data, aborted)
      .catch(() => {
        this.warn('Context lookup task failed.');
        // Never leave the model without a terminal answer when the connection is still current.
        this.finishLookup(lookup, contextResult('error', CONTEXT_MESSAGES.error), 'internal_error');
      })
      .finally(() => { this.lookupTasks.delete(task); });
    this.lookupTasks.add(task);
  }

  /** Immediate terminal error for a correlatable request that will not run. */
  private rejectLookup(slot: Slot<VoiceConnection>, id: string, message: string, reason: string, startedAtMs: number, query: string): void {
    this.stats.contextLookupsRejected += 1;
    this.answerLookup(slot, id, contextResult('error', message), reason, startedAtMs, query);
  }

  private onContextCancelled(slot: Slot<VoiceConnection>, raw: unknown): void {
    if (!Array.isArray(raw)) return;
    // An oversized cancellation is not partially honoured: conservatively cancel everything
    // pending on this connection.
    if (raw.length > CONTEXT_LOOKUP.maxCancelIds) { this.dropLookups(lookup => lookup.slot === slot, 'cancelled'); return; }
    const ids = new Set<string>();
    for (const value of raw) {
      const parsed = contextCancelIdSchema.safeParse(value);
      if (parsed.success) ids.add(parsed.data);
    }
    if (ids.size === 0) return;
    // Only lookups of this same connection are cancellable by it.
    this.dropLookups(lookup => lookup.slot === slot && ids.has(lookup.id), 'cancelled');
  }

  private async runLookup(lookup: ContextLookup, query: string, aborted: Promise<'aborted'>): Promise<void> {
    const unitId = this.record()?.unitId;
    if (!unitId) { this.dropLookups(candidate => candidate === lookup, 'session_missing'); return; }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), CONTEXT_LOOKUP.timeoutMs);
      timer.unref?.();
    });
    // Only the session's own unit is searched; a synchronous throw is a repository error too.
    const search = Promise.resolve()
      .then(() => this.context.repository.search(query, unitId))
      .then(sources => ({ sources: sources as unknown }), () => 'failed' as const);
    let outcome: { sources: unknown } | 'failed' | 'timeout' | 'aborted';
    try { outcome = await Promise.race([search, timedOut, aborted]); } finally { if (timer) clearTimeout(timer); }
    if (outcome === 'aborted') return;
    if (outcome === 'timeout') { this.finishLookup(lookup, contextResult('error', CONTEXT_MESSAGES.error), 'timeout'); return; }
    if (outcome === 'failed') { this.finishLookup(lookup, contextResult('error', CONTEXT_MESSAGES.error), 'repository_error'); return; }
    const shaped = this.contextResultFrom(outcome.sources, unitId);
    this.finishLookup(lookup, shaped.result, shaped.outcome);
  }

  /**
   * Repository output → bounded public evidence. Fails closed: entries that are malformed
   * (including unsafe IDs, invalid pages or blank versions), from another unit, not
   * speak-permitted, not `house` facts, or empty are excluded; a non-array, oversized
   * or wholly malformed result is an error. Only trusted metadata and clipped approved excerpts
   * are copied into fresh JSON-serializable objects; nothing else from the entry survives.
   */
  private contextResultFrom(raw: unknown, unitId: string): { result: VoiceContextResult; outcome: string } {
    if (!Array.isArray(raw) || raw.length > CONTEXT_LOOKUP.maxRepositoryResults) {
      return { result: contextResult('error', CONTEXT_MESSAGES.error), outcome: 'invalid_repository_result' };
    }
    const sources: SourceReference[] = [];
    const ids = new Set<string>();
    let wellFormed = 0;
    for (const entry of raw) {
      const parsed = repositorySourceSchema.safeParse(entry);
      if (!parsed.success) continue;
      wellFormed += 1;
      const source = parsed.data;
      // Approved house facts only: history (even if marked speakable) and web results are
      // never guest-disclosable through this voice path.
      if (source.unitId !== unitId || source.maySpeak !== true || source.kind !== 'house' || ids.has(source.id)) continue;
      const excerpt = oneLine(source.excerpt, CONTEXT_LOOKUP.maxExcerptChars);
      const version = oneLine(source.version, 100);
      if (!excerpt || !version) continue;
      ids.add(source.id);
      const reference: SourceReference = {
        id: source.id, title: oneLine(source.title, CONTEXT_LOOKUP.maxTitleChars) || 'House information', unitId: source.unitId,
        version, excerpt, kind: 'house', maySpeak: true, mayDisplay: source.mayDisplay
      };
      if (source.page !== undefined) reference.page = source.page;
      sources.push(reference);
      if (sources.length >= CONTEXT_LOOKUP.maxSources) break;
    }
    if (sources.length > 0) return { result: contextResult('ok', CONTEXT_MESSAGES.ok, sources), outcome: 'ok' };
    if (raw.length > 0 && wellFormed === 0) return { result: contextResult('error', CONTEXT_MESSAGES.error), outcome: 'invalid_repository_result' };
    return { result: contextResult('not_found', CONTEXT_MESSAGES.not_found), outcome: 'not_found' };
  }

  private finishLookup(lookup: ContextLookup, result: VoiceContextResult, outcome: string): void {
    // Cancelled/closed/superseded lookups were already removed (and counted) by dropLookups.
    if (this.lookups.get(lookup.key) !== lookup) return;
    this.lookups.delete(lookup.key);
    if (!this.lookupCurrent(lookup.slot, lookup.epoch)) {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(lookup.slot.gen, 'context_lookup_dropped', { reason: 'stale' });
      const completedMs = this.now();
      this.emitTrace({
        id: toolTraceId(lookup.id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: 'get_house_context',
        status: 'warning',
        startedAt: lookup.startedAt,
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - lookup.startedAtMs),
        summary: 'get_house_context dropped (stale)',
        input: { query: lookup.query },
        output: { status: 'error', message: 'Dropped (stale connection or mode epoch)', sourceCount: 0, sourceIds: [], outcome: 'stale' }
      });
      return;
    }
    this.answerLookup(lookup.slot, lookup.id, result, outcome, lookup.startedAtMs, lookup.query);
  }

  private answerLookup(
    slot: Slot<VoiceConnection>,
    id: string,
    result: VoiceContextResult,
    outcome: string,
    startedAtMs: number,
    query: string
  ): void {
    const conn = slot.conn;
    const emitLookupDone = (status: ExecutionTraceStep['status'], summary: string, extraOutput?: Record<string, unknown>): void => {
      const completedMs = this.now();
      this.emitTrace({
        id: toolTraceId(id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: 'get_house_context',
        status,
        startedAt: new Date(startedAtMs).toISOString(),
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - startedAtMs),
        summary: oneLine(summary, 200),
        input: { query },
        output: {
          status: result.status,
          message: result.message,
          sourceCount: result.sources.length,
          sourceIds: result.sources.map(source => source.id),
          ...(extraOutput ?? {})
        }
      });
    };
    if (!conn || !this.lookupCurrent(slot, slot.epoch)) {
      this.stats.contextLookupsDropped += 1;
      emitLookupDone('warning', 'get_house_context dropped (stale)', { outcome: 'stale' });
      return;
    }
    if (typeof conn.provideContext !== 'function') {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(slot.gen, 'context_lookup_dropped', { reason: 'unsupported' });
      emitLookupDone('warning', 'get_house_context dropped (unsupported)', { outcome: 'unsupported' });
      return;
    }
    try { conn.provideContext(id, result); }
    catch {
      this.onProviderError(slot, { code: 'context_response_failed', message: 'Voice rejected a context result.' });
      emitLookupDone('error', 'get_house_context failed (provider rejected response)', { outcome: 'context_response_failed' });
      return;
    }
    this.stats.contextLookupsAnswered += 1;
    if (result.status === 'ok') {
      let provided = this.providedSources.get(slot.gen);
      if (!provided) { provided = new Set(); this.providedSources.set(slot.gen, provided); }
      for (const source of result.sources) {
        provided.add(source.id);
        if (provided.size > CONTEXT_LOOKUP.maxLinkableSourceIds) {
          const oldest = provided.values().next();
          if (!oldest.done) provided.delete(oldest.value);
        }
      }
    }
    this.logLookup(slot.gen, 'context_lookup_answered', {
      status: result.status, outcome, sources: result.sources.length,
      sourceIds: result.sources.map(source => source.id).join(',').slice(0, 500)
    });
    const traceStatus: ExecutionTraceStep['status'] =
      result.status === 'ok' ? 'ok' : result.status === 'not_found' ? 'warning' : 'error';
    const traceSummary =
      result.status === 'ok'
        ? `get_house_context → ${result.sources.length} approved source(s)`
        : `get_house_context → ${result.status} (${outcome})`;
    emitLookupDone(traceStatus, traceSummary, { outcome });
  }

  /** Removes matching pending lookups without any response; their tasks resolve immediately. */
  private dropLookups(match: (lookup: { slot: Slot<VoiceConnection>; id: string }) => boolean, reason: string, closedGen?: number): void {
    let dropped = 0;
    const completedMs = this.now();
    const completedAt = new Date(completedMs).toISOString();
    for (const [key, lookup] of [...this.lookups]) {
      if (!match(lookup)) continue;
      this.lookups.delete(key);
      lookup.abort();
      dropped += 1;
      this.emitTrace({
        id: toolTraceId(lookup.id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: 'get_house_context',
        status: 'warning',
        startedAt: lookup.startedAt,
        completedAt,
        durationMs: Math.max(0, completedMs - lookup.startedAtMs),
        summary: `get_house_context cancelled (${reason})`,
        input: { query: lookup.query },
        output: { status: 'error', message: `Cancelled (${reason})`, sourceCount: 0, sourceIds: [], outcome: reason }
      });
    }
    for (const [key, call] of [...this.toolCalls]) {
      if (!match(call)) continue;
      this.toolCalls.delete(key);
      call.abort();
      dropped += 1;
      this.emitTrace({
        id: toolTraceId(call.id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: call.name,
        status: 'warning',
        startedAt: call.startedAt,
        completedAt,
        durationMs: Math.max(0, completedMs - call.startedAtMs),
        summary: `${call.name} cancelled (${reason})`,
        input: { args: call.args },
        output: { status: 'error', message: `Cancelled (${reason})`, sourceCount: 0, sourceIds: [], outcome: reason }
      });
    }
    if (dropped > 0) {
      this.stats.contextLookupsDropped += dropped;
      this.log('context_lookup_dropped', 'system', { reason, count: dropped });
    }
    if (closedGen !== undefined) { this.lookupBudgets.delete(closedGen); this.providedSources.delete(closedGen); }
  }

  // ---- extended voice tool calls (5 read-only / draft-only tools) -------------------------

  private onToolRequest(slot: Slot<VoiceConnection>, raw: unknown): void {
    if (!this.lookupCurrent(slot, slot.epoch)) { this.stats.contextLookupsDropped += 1; return; }
    const executor = this.context.executeVoiceTool;
    if (typeof executor !== 'function') { this.stats.contextLookupsDropped += 1; return; }
    const budget = this.lookupBudget(slot.gen);
    const parsed = voiceToolRequestSchema.safeParse(raw);
    if (!parsed.success) {
      this.stats.contextLookupsRejected += 1;
      this.logLookup(slot.gen, 'voice_tool_rejected', { reason: 'invalid_request' });
      return;
    }
    const req: VoiceToolRequest = parsed.data;
    const key = `${slot.gen}:${req.id}`;
    if (budget.seen.has(req.id) || this.toolCalls.has(key) || this.lookups.has(key)) {
      this.stats.contextLookupsRejected += 1;
      this.logLookup(slot.gen, 'voice_tool_rejected', { reason: 'duplicate_id', tool: req.name });
      return;
    }
    budget.seen.add(req.id);
    if (budget.seen.size > CONTEXT_LOOKUP.maxSeenIds) {
      const oldest = budget.seen.values().next();
      if (!oldest.done) budget.seen.delete(oldest.value);
    }
    const now = this.now();
    if (slot.haltStartedAt !== undefined && !slot.haltEndsOnAnyNewItem && now - slot.haltStartedAt < LIMITS.stopSuppressMs) {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(slot.gen, 'voice_tool_dropped', { reason: 'stopped', tool: req.name });
      return;
    }
    budget.total += 1;
    if (budget.total > CONTEXT_LOOKUP.maxPerConnection) {
      this.rejectToolCall(slot, req.id, req.name, CONTEXT_MESSAGES.busy, 'connection_budget', now, req.args);
      return;
    }
    if (now - budget.windowStart >= CONTEXT_LOOKUP.windowMs) { budget.windowStart = now; budget.inWindow = 0; }
    let active = 0;
    for (const call of this.toolCalls.values()) if (call.slot === slot) active += 1;
    for (const lookup of this.lookups.values()) if (lookup.slot === slot) active += 1;
    if (active >= VOICE_TOOL_MAX_ACTIVE) {
      this.rejectToolCall(slot, req.id, req.name, CONTEXT_MESSAGES.busy, 'concurrency_limited', now, req.args);
      return;
    }
    if (budget.inWindow >= CONTEXT_LOOKUP.maxPerWindow) {
      this.rejectToolCall(slot, req.id, req.name, CONTEXT_MESSAGES.busy, 'rate_limited', now, req.args);
      return;
    }
    budget.inWindow += 1;

    let abort: () => void = () => undefined;
    const aborted = new Promise<'aborted'>(resolve => { abort = () => resolve('aborted'); });
    const startedAt = new Date(now).toISOString();
    const pending: PendingVoiceToolCall = { key, id: req.id, name: req.name, args: req.args, startedAtMs: now, startedAt, slot, epoch: slot.epoch, abort: () => abort() };
    this.toolCalls.set(key, pending);
    this.stats.contextLookupsStarted += 1;
    this.emitTrace({
      id: toolTraceId(req.id),
      sessionId: this.sessionId,
      stage: 'voice-tool',
      nodeName: req.name,
      status: 'running',
      startedAt,
      summary: `Running ${req.name}…`,
      input: { args: req.args }
    });
    const task: Promise<void> = this.runVoiceTool(pending, req, executor, aborted)
      .catch(() => {
        this.warn('Voice tool task failed.');
        this.finishToolCall(pending, toolResult('error', CONTEXT_MESSAGES.error), 'internal_error');
      })
      .finally(() => { this.lookupTasks.delete(task); });
    this.lookupTasks.add(task);
  }

  private onToolCancelled(slot: Slot<VoiceConnection>, raw: unknown): void {
    if (!Array.isArray(raw)) return;
    if (raw.length > CONTEXT_LOOKUP.maxCancelIds) { this.dropLookups(call => call.slot === slot, 'cancelled'); return; }
    const ids = new Set<string>();
    for (const value of raw) {
      const parsed = contextCancelIdSchema.safeParse(value);
      if (parsed.success) ids.add(parsed.data);
    }
    if (ids.size === 0) return;
    this.dropLookups(call => call.slot === slot && ids.has(call.id), 'cancelled');
  }

  private rejectToolCall(
    slot: Slot<VoiceConnection>,
    id: string,
    toolName: string,
    message: string,
    reason: string,
    startedAtMs: number,
    args: Record<string, unknown>
  ): void {
    this.stats.contextLookupsRejected += 1;
    this.answerToolCall(slot, id, toolName, toolResult('error', message), reason, startedAtMs, args);
  }

  private async runVoiceTool(
    pending: PendingVoiceToolCall,
    request: VoiceToolRequest,
    executor: NonNullable<ContextPort['executeVoiceTool']>,
    aborted: Promise<'aborted'>
  ): Promise<void> {
    const record = this.record();
    if (!record) { this.dropLookups(candidate => candidate === pending, 'session_missing'); return; }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), CONTEXT_LOOKUP.timeoutMs);
      timer.unref?.();
    });
    const exec = Promise.resolve()
      .then(() => executor({
        sessionId: this.sessionId,
        unitId: record.unitId,
        ...(record.reservationId ? { reservationId: record.reservationId } : {}),
        request
      }))
      .then(result => ({ result: result as unknown }), () => 'failed' as const);
    let outcome: { result: unknown } | 'failed' | 'timeout' | 'aborted';
    try { outcome = await Promise.race([exec, timedOut, aborted]); } finally { if (timer) clearTimeout(timer); }
    if (outcome === 'aborted') return;
    if (outcome === 'timeout') { this.finishToolCall(pending, toolResult('error', CONTEXT_MESSAGES.error), 'timeout'); return; }
    if (outcome === 'failed') { this.finishToolCall(pending, toolResult('error', CONTEXT_MESSAGES.error), 'executor_error'); return; }
    const shaped = this.voiceToolResultFrom(request.name, outcome.result, record.unitId);
    this.finishToolCall(pending, shaped.result, shaped.outcome);
  }

  private voiceToolResultFrom(
    toolName: string,
    raw: unknown,
    unitId: string
  ): { result: VoiceToolResult; outcome: string } {
    const parsed = voiceToolResultSchema.safeParse(raw);
    if (!parsed.success) {
      return { result: toolResult('error', CONTEXT_MESSAGES.error), outcome: 'invalid_tool_result' };
    }
    const { status, data } = parsed.data;
    const message = oneLine(parsed.data.message, 320) || (status === 'ok' ? CONTEXT_MESSAGES.ok : status === 'not_found' ? CONTEXT_MESSAGES.not_found : CONTEXT_MESSAGES.error);
    let safeSources: SourceReference[] | undefined;
    if (Array.isArray(parsed.data.sources)) {
      const filtered: SourceReference[] = [];
      const seenIds = new Set<string>();
      for (const entry of parsed.data.sources) {
        const parsedSrc = repositorySourceSchema.safeParse(entry);
        if (!parsedSrc.success) continue;
        const src = parsedSrc.data;
        if (src.maySpeak !== true || seenIds.has(src.id)) continue;
        if (toolName === 'search_public_web' || toolName === 'inspect_public_page') {
          const validWeb = src.kind === 'web';
          const validHouse = src.kind === 'house' && src.unitId === unitId;
          if (!validWeb && !validHouse) continue;
        } else {
          if (src.kind !== 'house' || src.unitId !== unitId) continue;
        }
        const excerpt = oneLine(src.excerpt, CONTEXT_LOOKUP.maxExcerptChars);
        const version = oneLine(src.version, 100);
        if (!excerpt || !version) continue;
        seenIds.add(src.id);
        const safeUrl = safeCardHttpUrl(src.url);
        const ref: SourceReference = {
          id: src.id,
          title: oneLine(src.title, CONTEXT_LOOKUP.maxTitleChars) || 'House information',
          unitId: src.unitId,
          version,
          excerpt,
          kind: src.kind,
          maySpeak: true,
          mayDisplay: src.mayDisplay,
          ...(safeUrl ? { url: safeUrl } : {}),
          ...(src.publishedAt ? { publishedAt: oneLine(src.publishedAt, 80) } : {})
        };
        if (src.page !== undefined) ref.page = src.page;
        filtered.push(ref);
        if (filtered.length >= CONTEXT_LOOKUP.maxSources) break;
      }
      safeSources = filtered;
    }
    let safeCards: ScreenCard[] | undefined;
    if (status === 'ok' && Array.isArray(parsed.data.cards)) {
      const filteredCards: ScreenCard[] = [];
      for (const rawCard of parsed.data.cards) {
        const parsedCard = toolScreenCardSchema.safeParse(rawCard);
        if (!parsedCard.success) continue;
        const c = parsedCard.data;
        const cardTitle = oneLine(c.title, 160);
        const cardBody = oneLine(c.body, 800);
        if (!cardTitle || !cardBody) continue;
        const safeUrl = safeCardHttpUrl(c.url);
        const cleanItems = c.items
          ?.map(item => oneLine(item, 240))
          .filter(item => item.length > 0)
          .slice(0, 6);
        filteredCards.push({
          id: c.id,
          kind: c.kind,
          title: cardTitle,
          body: cardBody,
          sourceIds: c.sourceIds.slice(0, 10),
          ...(c.simulated !== undefined ? { simulated: c.simulated } : {}),
          ...(safeUrl ? { url: safeUrl } : {}),
          ...(c.category ? { category: c.category } : {}),
          ...(cleanItems && cleanItems.length > 0 ? { items: cleanItems } : {})
        });
        if (filteredCards.length >= 3) break;
      }
      if (filteredCards.length > 0) safeCards = filteredCards;
    }
    const hasData = data !== undefined && Object.keys(data).length > 0;
    if (status === 'ok' && !hasData && !safeCards && Array.isArray(parsed.data.sources) && parsed.data.sources.length > 0 && (!safeSources || safeSources.length === 0)) {
      return { result: toolResult('not_found', CONTEXT_MESSAGES.not_found, { sources: [] }), outcome: 'not_found' };
    }
    return {
      result: toolResult(status, message, {
        ...(status === 'ok' && hasData ? { data } : {}),
        ...(safeSources ? { sources: safeSources } : {}),
        ...(safeCards ? { cards: safeCards } : {})
      }),
      outcome: status
    };
  }

  private finishToolCall(pending: PendingVoiceToolCall, result: VoiceToolResult, outcome: string): void {
    if (this.toolCalls.get(pending.key) !== pending) return;
    this.toolCalls.delete(pending.key);
    if (!this.lookupCurrent(pending.slot, pending.epoch)) {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(pending.slot.gen, 'voice_tool_dropped', { reason: 'stale', tool: pending.name });
      const completedMs = this.now();
      this.emitTrace({
        id: toolTraceId(pending.id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: pending.name,
        status: 'warning',
        startedAt: pending.startedAt,
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - pending.startedAtMs),
        summary: `${pending.name} dropped (stale)`,
        input: { args: pending.args },
        output: { status: 'error', message: 'Dropped (stale connection or mode epoch)', sourceCount: 0, sourceIds: [], outcome: 'stale' }
      });
      return;
    }
    this.answerToolCall(pending.slot, pending.id, pending.name, result, outcome, pending.startedAtMs, pending.args);
  }

  private answerToolCall(
    slot: Slot<VoiceConnection>,
    id: string,
    toolName: string,
    result: VoiceToolResult,
    outcome: string,
    startedAtMs: number,
    args: Record<string, unknown>
  ): void {
    const conn = slot.conn;
    const sources = result.sources ?? [];
    const emitToolDone = (status: ExecutionTraceStep['status'], summary: string, extraOutput?: Record<string, unknown>): void => {
      const completedMs = this.now();
      this.emitTrace({
        id: toolTraceId(id),
        sessionId: this.sessionId,
        stage: 'voice-tool',
        nodeName: toolName,
        status,
        startedAt: new Date(startedAtMs).toISOString(),
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - startedAtMs),
        summary: oneLine(summary, 200),
        input: { args },
        output: {
          status: result.status,
          message: result.message,
          sourceCount: sources.length,
          sourceIds: sources.map(source => source.id),
          ...(result.data !== undefined ? { data: result.data } : {}),
          ...(extraOutput ?? {})
        }
      });
    };
    if (!conn || !this.lookupCurrent(slot, slot.epoch)) {
      this.stats.contextLookupsDropped += 1;
      emitToolDone('warning', `${toolName} dropped (stale)`, { outcome: 'stale' });
      return;
    }
    if (typeof conn.provideToolResult !== 'function') {
      this.stats.contextLookupsDropped += 1;
      this.logLookup(slot.gen, 'voice_tool_dropped', { reason: 'unsupported', tool: toolName });
      emitToolDone('warning', `${toolName} dropped (unsupported)`, { outcome: 'unsupported' });
      return;
    }
    try { conn.provideToolResult(id, result); }
    catch {
      this.onProviderError(slot, { code: 'tool_response_failed', message: 'Voice rejected a tool result.' });
      emitToolDone('error', `${toolName} failed (provider rejected response)`, { outcome: 'tool_response_failed' });
      return;
    }
    this.stats.contextLookupsAnswered += 1;
    if (result.status === 'ok' && result.cards && result.cards.length > 0) {
      for (const card of result.cards) {
        try { this.store.upsertCard(this.sessionId, card); } catch { /* session may have ended */ }
      }
    }
    if (result.status === 'ok' && sources.length > 0) {
      let provided = this.providedSources.get(slot.gen);
      if (!provided) { provided = new Set(); this.providedSources.set(slot.gen, provided); }
      for (const source of sources) {
        provided.add(source.id);
        if (provided.size > CONTEXT_LOOKUP.maxLinkableSourceIds) {
          const oldest = provided.values().next();
          if (!oldest.done) provided.delete(oldest.value);
        }
      }
    }
    this.logLookup(slot.gen, 'voice_tool_answered', {
      tool: toolName,
      status: result.status,
      outcome,
      sources: sources.length
    });
    const traceStatus: ExecutionTraceStep['status'] =
      result.status === 'ok' ? 'ok' : result.status === 'not_found' ? 'warning' : 'error';
    const traceSummary =
      result.status === 'ok'
        ? `${toolName} → ok${sources.length > 0 ? ` (${sources.length} source${sources.length === 1 ? '' : 's'})` : ''}`
        : `${toolName} → ${result.status} (${outcome})`;
    emitToolDone(traceStatus, traceSummary, { outcome });
  }

  /**
   * Provider-claimed source IDs for an assistant item, reduced to IDs this runtime delivered as
   * speakable evidence to the same connection (deduplicated, bounded). Anything else is dropped.
   */
  private linkableSourceIds(gen: number, claimed: readonly string[] | undefined): string[] {
    const provided = this.providedSources.get(gen);
    if (!provided || !claimed || claimed.length === 0) return [];
    return [...new Set(claimed)].filter(id => provided.has(id)).slice(0, LIMITS.maxSourceIdsPerItem);
  }

  // ---- central Station lines ----------------------------------------------------------------

  /**
   * A confirmed Station line from the central API (acknowledgement, pending/degraded notice,
   * confirmed update). In AI mode with a live voice the model relays it as its next turn (its
   * spoken words are transcribed as usual); otherwise it becomes a guest-visible chat line.
   * Never invented here: voice only renders what central returned.
   */
  stationLine(text: string): boolean {
    const record = this.record();
    if (!record || record.status !== 'active' || this.ended) return false;
    const line = this.guardText(text.replace(/\s+/g, ' ').trim()).slice(0, 1000);
    if (!line) return false;
    const voice = this.voice;
    if (record.mode === 'ai' && voice?.conn && this.isLive(voice) && voice.conn.announce) {
      try {
        voice.conn.announce(line, record.modeEpoch);
        return true;
      } catch {
        this.onProviderError(voice, { code: 'announce_failed', message: 'Voice rejected a Station line.' });
      }
    }
    const item = this.store.appendTranscript(this.sessionId, {
      participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: record.language, text: line, sourceIds: [],
      delivery: 'generated', recipient: 'guest', provider: 'station-central', modeEpoch: record.modeEpoch, final: true
    });
    if (item) this.emitSpeechTrace(item);
    return item !== null && item !== undefined;
  }

  /** Code guard for model-bound values and model output (identity when the port has none). */
  private guardText<T>(value: T): T {
    const guard = this.context.guardModelText;
    if (!guard) return value;
    return guardDeep(value, text => guard(this.sessionId, text));
  }

  private guarded(conn: VoiceConnection): VoiceConnection {
    const guard = this.context.guardModelText;
    return guard ? guardVoiceConnection(conn, text => guard(this.sessionId, text)) : conn;
  }

  // ---- supervisor -------------------------------------------------------------------------

  private requestGuidance(input: { role: SourceRole; text: string; triggerItemId?: string; reply: boolean }): void {
    if (this.ended || this.context.centralAuthority) return;
    let request = input;
    if (this.replyOwed) { request = { ...request, reply: true }; this.replyOwed = false; }
    if (this.supervisorBusy) {
      // Coalesce: keep only the latest request; a reply obligation is never lost.
      this.supervisorPending = { ...request, reply: request.reply || (this.supervisorPending?.reply ?? false) };
      return;
    }
    this.supervisorBusy = true;
    // Never an unhandled rejection: a supervisor failure must not take down other sessions.
    this.supervisorIdle = this.runSupervisor(request)
      .catch(() => { this.warn('Supervisor task failed.'); })
      .finally(() => {
        this.supervisorBusy = false;
        const next = this.supervisorPending;
        this.supervisorPending = null;
        if (next && !this.ended) this.requestGuidance(next);
      });
  }

  private async runSupervisor(request: { role: SourceRole; text: string; triggerItemId?: string; reply: boolean }): Promise<void> {
    const record = this.record();
    if (!record || record.status !== 'active') return;
    const basedOnVersion = record.version;
    const modeEpoch = record.modeEpoch;
    const startedMs = this.now();
    const startedAt = new Date(startedMs).toISOString();
    const traceId = `trc_sup_${++this.traceSeq}`;
    let sources: SourceReference[] = [];
    try {
      sources = (await withTimeout(this.context.repository.search(request.text, record.unitId), LIMITS.supervisorTimeoutMs, 'context'))
        .filter(source => source.unitId === record.unitId).slice(0, 20);
    } catch {
      this.log('context_unavailable', 'system');
    }
    if (this.ended || !this.record()) return;
    const supervisorTraceInput = { role: request.role, text: safe(request.text, 400), sourceCount: sources.length };
    this.emitTrace({
      id: traceId,
      sessionId: this.sessionId,
      stage: 'supervisor',
      nodeName: 'Background Supervisor',
      status: 'running',
      startedAt,
      live: this.providers.capabilities.supervisor,
      provider: this.providers.capabilities.supervisor ? 'gemini-supervisor' : 'local-guidance',
      summary: `Evaluating ${request.role} turn against ${sources.length} source(s)…`,
      input: supervisorTraceInput
    });
    const snapshot = buildSnapshot(record, 'operator', this.providerHealth(), this.isDemo());
    // Everything the supervisor model sees passes the code guard too.
    const input = this.guardText({ session: snapshot, role: request.role, text: request.text, sources });
    let result: SupervisorResult | unknown;
    let simulated = !this.providers.capabilities.supervisor;
    if (this.providers.capabilities.supervisor) {
      try {
        result = await withTimeout(this.providers.supervise(input), LIMITS.supervisorTimeoutMs, 'supervisor');
      } catch {
        this.log('supervisor_failed', 'provider');
        simulated = true;
        result = this.safeLocal(input);
      }
    } else {
      result = this.safeLocal(input);
    }
    if (this.ended) {
      const completedMs = this.now();
      this.emitTrace({
        id: traceId,
        sessionId: this.sessionId,
        stage: 'supervisor',
        nodeName: 'Background Supervisor',
        status: 'warning',
        startedAt,
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - startedMs),
        live: !simulated,
        provider: !simulated ? 'gemini-supervisor' : 'local-guidance',
        summary: 'wait (discarded) — session ended',
        input: supervisorTraceInput,
        output: { action: 'wait', status: 'discarded', discardReason: 'session_ended', text: '', sourceIds: [], uncertainties: [], hasScreenCard: false }
      });
      return;
    }
    const current = this.record();
    if (!current) return;
    const gateRequest: GuidanceRequest = { sessionId: this.sessionId, basedOnVersion, modeEpoch, role: request.role, sources };
    if (request.triggerItemId) gateRequest.triggerItemId = request.triggerItemId;
    const decision = gateGuidance(current, gateRequest, result, { simulated, now: new Date(this.now()).toISOString() });
    this.store.addGuidance(this.sessionId, decision.guidance);
    this.sink.guidance(this.sessionId, decision.guidance);
    const completedMs = this.now();
    const usedLiveSupervisor = !simulated;
    const discardSuffix =
      decision.guidance.status === 'discarded' && decision.guidance.discardReason
        ? ` — ${oneLine(decision.guidance.discardReason, 120)}`
        : '';
    this.emitTrace({
      id: traceId,
      sessionId: this.sessionId,
      stage: 'supervisor',
      nodeName: 'Background Supervisor',
      status: decision.guidance.status === 'applied' ? 'ok' : 'warning',
      startedAt,
      completedAt: new Date(completedMs).toISOString(),
      durationMs: Math.max(0, completedMs - startedMs),
      live: usedLiveSupervisor,
      provider: usedLiveSupervisor ? 'gemini-supervisor' : 'local-guidance',
      summary: oneLine(`${decision.guidance.action} (${decision.guidance.status})${discardSuffix}`, 200),
      input: supervisorTraceInput,
      output: {
        action: decision.guidance.action,
        status: decision.guidance.status,
        ...(decision.guidance.discardReason ? { discardReason: decision.guidance.discardReason } : {}),
        text: decision.guidance.text,
        sourceIds: decision.guidance.sourceIds,
        uncertainties: decision.guidance.uncertainties,
        hasScreenCard: Boolean(decision.card)
      }
    });
    if (decision.guidance.status === 'discarded' && decision.guidance.discardReason === GUIDANCE_NEWER_SPEECH && request.reply) {
      // The typed question still deserves a reply; the run for the newer speech answers it.
      if (this.supervisorPending) this.supervisorPending.reply = true;
      else this.replyOwed = true;
    }
    if (decision.guidance.status !== 'applied' || current.status !== 'active') return;
    if (decision.card) this.store.addCard(this.sessionId, decision.card);
    if (current.mode !== 'ai') return;
    const voice = this.voice;
    if (voice?.conn && this.isLive(voice) && !request.reply) {
      // The voice never receives private freeform guidance derived from non-speakable material.
      const forVoice = decision.speakable ? decision.voiceGuidance : undefined;
      if (forVoice) { try { voice.conn.guide(forVoice); } catch { this.onProviderError(voice, { code: 'guide_failed', message: 'Voice rejected guidance.' }); } }
      return;
    }
    if (request.reply) {
      const reply = guestReply(decision, current.language);
      const replyItem = this.store.appendTranscript(this.sessionId, {
        participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: current.language, text: reply.text, sourceIds: reply.sourceIds,
        delivery: 'generated', recipient: 'guest', provider: simulated ? 'local-demo' : 'supervisor-text', modeEpoch: current.modeEpoch, final: true
      });
      if (replyItem) this.emitSpeechTrace(replyItem);
    }
  }

  private safeLocal(input: Parameters<ContextPort['buildLocalGuidance']>[0]): unknown {
    try { return this.context.buildLocalGuidance(input); } catch { return { action: 'wait', text: '', sourceIds: [], uncertainties: ['Local guidance unavailable.'] }; }
  }
}
