import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  caseCategorySchema,
  caseDraftSnapshotSchema,
  caseScenarioFileSchema,
  parentTicketSchema,
  teamSchema,
  type CaseCategory,
  type CaseDraftSnapshot,
  type CaseIntakePayload,
  type ContextRepository,
  type ExecutionTraceStatus,
  type ExecutionTraceStep,
  type GuestCase,
  type GuestTicketStatusView,
  type Language,
  type ParentTicket,
  type PlaybookEntry,
  type ProviderConfig,
  type ScreenCard,
  type ScreenCardCategory,
  type SourceReference,
  type Team,
  type VoiceToolRequest,
  type VoiceToolResult
} from '@arbio-station/voice-contracts';
import {
  createArbioOpsStore,
  loadArbioDataset,
  type ArbioDataset,
  type ArbioOpsStore,
  type ProactiveSignal,
  type SituationRecord,
  type UnitSummary
} from '@arbio-station/arbio-ops';
import {
  extractPublicPage,
  safePublicHttpUrl,
  searchPublicWeb,
  type PublicPageExtractOptions,
  type PublicWebSearchOptions
} from '@arbio-station/context';
import {
  createTriagePipeline,
  type CaseFact,
  type CaseLanguage,
  type CasePhotoInput,
  type OnCallShiftInfo,
  type TranscriptTurn,
  type TriageContext,
  type TriagePipeline
} from '@arbio-station/triage';
import {
  createTicketService,
  TicketError,
  TicketNotFoundError,
  type IngestResult,
  type TicketEvent,
  type TicketService
} from '@arbio-station/v2t-tickets';
import type { ArbioBridge } from './arbio/bridge.ts';
import { speakableStatus } from './arbio/bridge.ts';
import { redactCodes, redactCodesDeep, registerCodesFromSmartLocks } from './arbio/codeGuard.ts';
import { backupAccessReply, detectIntentKinds } from './arbio/intents.ts';

const MAX_DRAFTS_IN_MEMORY = 500;
const MAX_TRACE_STEPS_PER_SESSION = 250;
const MAX_TRACE_SESSIONS = 500;
const TICKETING_HTTP_TIMEOUT_MS = 4_000;
const MAX_TICKETING_RESPONSE_BYTES = 256 * 1024;

let cachedDefaultDataset: ArbioDataset | null = null;
let cachedDefaultPlaybooks: PlaybookEntry[] | null = null;

function getDefaultDataset(): ArbioDataset {
  if (!cachedDefaultDataset) {
    cachedDefaultDataset = loadArbioDataset();
  }
  return cachedDefaultDataset;
}

function loadDefaultPlaybooks(): PlaybookEntry[] {
  if (cachedDefaultPlaybooks) return cachedDefaultPlaybooks;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, '../../../fixtures/cases/case-scenarios.json'),
    resolve(process.cwd(), 'fixtures/cases/case-scenarios.json')
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const raw = JSON.parse(readFileSync(candidate, 'utf8')) as unknown;
      const parsed = caseScenarioFileSchema.safeParse(raw);
      if (parsed.success) {
        cachedDefaultPlaybooks = parsed.data.playbooks;
        return cachedDefaultPlaybooks;
      }
    } catch {
      // Fall through to empty playbooks
    }
  }
  cachedDefaultPlaybooks = [];
  return cachedDefaultPlaybooks;
}

function clampShort(text: string, max = 480): string {
  const cleaned = text.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function clampLong(text: string, max = 3_900): string {
  const cleaned = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ' ').trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function normalizeCaseLanguage(lang: string | undefined): CaseLanguage {
  const prefix = (lang ?? 'en').trim().toLowerCase().slice(0, 2);
  if (prefix === 'de' || prefix === 'fr' || prefix === 'it' || prefix === 'en') {
    return prefix;
  }
  return 'en';
}

function parseEurAmount(rawNumber: string): number | undefined {
  const cleaned = rawNumber.trim();
  if (!cleaned) return undefined;
  let normalized = cleaned;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) {
    normalized = cleaned.replace(/,/g, '');
  } else if (/^\d+,\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(',', '.');
  }
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Extracts a relevant repair/vendor quote EUR amount from unit operational emails
 * (e.g. Kowalczyk 4.380,00 EUR boiler quote on Lindenhof Loft 31 heating issues).
 * Staff-private internal enrichment only — NEVER exposed to guests.
 */
function inferEstimatedCostFromUnitEmails(
  arbioOps: ArbioOpsStore,
  unitId: string,
  issueText: string
): { amountEur: number; emailId: string; subject: string } | undefined {
  const emails = arbioOps.getUnitEmails(unitId);
  if (emails.length === 0) return undefined;

  const issueLower = issueText.toLowerCase();
  const isHeatingTopic = /\b(heat|heating|boiler|therme|gastherme|hot\s*water|warmwasser|radiator|heizung|f\.?28|cold|kalt|vaillant)\b/i.test(issueLower);

  let best: { amountEur: number; emailId: string; subject: string } | undefined;

  for (const email of emails) {
    const combined = `${email.subject}\n${email.body}`;
    const isQuoteEmail = /\b(angebot|quote|offer|kostenvoranschlag|reparatur|austausch|surcharge|call\s*out|ersatz|therme|boiler)\b/i.test(combined);
    if (!isQuoteEmail) continue;

    const emailIsHeating = /\b(gastherme|therme|boiler|heizung|heating|vaillant|heizkörper|warmwasser)\b/i.test(combined);
    if (emailIsHeating && !isHeatingTopic) continue;

    const matches = [...combined.matchAll(/(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:EUR|€)/gi)];
    for (const match of matches) {
      const amount = match[1] ? parseEurAmount(match[1]) : undefined;
      if (amount !== undefined && (!best || amount > best.amountEur)) {
        best = { amountEur: amount, emailId: email.id, subject: email.subject };
      }
    }
  }

  return best;
}

function matchSituationForUnit(
  arbioOps: ArbioOpsStore,
  unitId: string,
  reservationId: string | undefined,
  issueText: string
): SituationRecord | undefined {
  const unitSituations = arbioOps.getSituations(unitId);
  if (unitSituations.length === 0) return undefined;

  if (reservationId) {
    const byRes = unitSituations.find((s) => s.refs.reservationResourceIds?.includes(reservationId));
    if (byRes) return byRes;
  }

  const tokens = issueText
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/i)
    .filter((t) => t.length >= 3);

  if (tokens.length > 0) {
    let top: { situation: SituationRecord; score: number } | undefined;
    for (const sit of unitSituations) {
      const hay = `${sit.title} ${sit.whatIsGoingOn}`.toLowerCase();
      let score = 0;
      for (const token of tokens) {
        if (hay.includes(token)) score += 1;
      }
      if (score > 0 && (!top || score > top.score)) {
        top = { situation: sit, score };
      }
    }
    if (top && top.score >= 2) return top.situation;
  }

  return unitSituations.length === 1 ? unitSituations[0] : undefined;
}

const GUEST_STRIP_PATTERNS: readonly RegExp[] = [
  /\[category:[a-z-]+\]\s*/gi,
  /\bBuilding occupancy:[^.\n]*\.?/gi,
  /\bStaff note:[^.\n]*\.?/gi,
  /\bbuilding-full-no-relocation\b/gi,
  /\b(?:owner\s+(?:approval\s+)?threshold|approval\s+threshold|cost\s+threshold|est\.?\s*cost|estimated\s+cost|repair\s+quote|vendor\s+quote|weekend\s+surcharge|surcharge)[^.!?\n]{0,80}/gi,
  /(?:€\s*\d[\d.,]*|\b\d[\d.,]*\s*(?:EUR\b|euros?\b|€))/gi,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  /(?:\+\d{1,3}[\s.-]?(?:\(0\)[\s.-]?)?\d{1,5}(?:[\s./-]?\d{2,6}){1,4}|\b0\d{2,4}[\s./-]\d{3,8}(?:[\s./-]\d{1,6})?)/g,
  /\b(?:Frau\s+Wei(?:ß|ss)|Herr\s+Lechner|Herbert\s+Lechner|Sabine\s+Reiter|Frau\s+Reiter|Mehmet\s+Aksoy|Lindenhof\s+Grundbesitz(?:\s+GmbH)?|HV\s+Brandl|Hausverwaltung\s+Brandl|Haustechnik\s+Kowalczyk)\b/gi,
  /\b(?:owner\s+(?:name|email|phone|contact|consent|veto)|pre-?work\s+consent|conflict\s+warning|smart-?lock\s+battery|battery\s+(?:at\s+)?\d+%)\b/gi
];

function sanitizeGuestFacingText(text: string, fallback = 'Our support team is actively working on your request.'): string {
  let cleaned = text;
  for (const pattern of GUEST_STRIP_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ');
  }
  cleaned = cleaned
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeGuestTicketView(view: GuestTicketStatusView): GuestTicketStatusView {
  return {
    ticketId: view.ticketId,
    title: clampShort(sanitizeGuestFacingText(view.title, 'Guest support request'), 500),
    status: view.status,
    urgencyLevel: view.urgencyLevel,
    guestStatus: clampShort(sanitizeGuestFacingText(view.guestStatus), 500),
    updatedAt: view.updatedAt,
    ...(view.dueBy ? { dueBy: view.dueBy } : {}),
    visibleEvents: view.visibleEvents
      .filter((e) => e.guestVisible === true)
      .slice(-50)
      .map((e) => ({
        at: e.at,
        actor: e.actor,
        kind: e.kind,
        text: clampLong(sanitizeGuestFacingText(e.text), 4_000),
        guestVisible: true as const
      }))
  };
}

function buildGuestSafeSummary(draft: CaseDraftSnapshot, transcript: TranscriptTurn[]): string {
  const guestTurns = transcript
    .filter((t) => t.speaker === 'guest')
    .map((t) => t.text.trim())
    .filter((text) => text.length > 0);
  const guestFactsText = draft.facts
    .filter((f) => f.source !== 'staff')
    .map((f) => `${f.key}: ${f.value}`)
    .join('; ');
  const candidate =
    guestTurns.length > 0
      ? guestTurns.slice(-4).join(' ')
      : guestFactsText || 'Support request submitted for your apartment.';
  return clampLong(sanitizeGuestFacingText(candidate, 'Support request submitted for your apartment.'), 4_000);
}

async function readBoundedUtf8Response(response: Response, maxBytes: number): Promise<string | null> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return null;
    }
  }
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text, 'utf8') <= maxBytes ? text : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

/**
 * Strips all staff-private fields from a `CaseDraftSnapshot` before sending to a guest.
 * SECURITY INVARIANT:
 *  - `urgency` is always `undefined` (omitted) so internal urgency reasons/modifiers never leak
 *  - `conflictWarnings` is always `[]`
 *  - `buildingOccupancy` is always `undefined` (omitted)
 *  - Every photo's `aiObservation` is stripped
 *  - Staff-authored facts are excluded and summary is scrubbed of staff-private patterns
 */
export function sanitizeDraftForGuest(draft: CaseDraftSnapshot): CaseDraftSnapshot {
  const safeSummary = draft.summary ? clampLong(sanitizeGuestFacingText(draft.summary, ''), 4_000) : '';
  const safe: CaseDraftSnapshot = {
    sessionId: draft.sessionId,
    unitId: draft.unitId,
    ...(draft.reservationId ? { reservationId: draft.reservationId } : {}),
    ...(draft.category ? { category: draft.category } : {}),
    summary: safeSummary,
    facts: draft.facts
      .filter((f) => f.source !== 'staff')
      .map((f) => ({ ...f })),
    attemptedSteps: [...draft.attemptedSteps],
    photos: draft.photos.map((p) => ({ id: p.id, caption: p.caption })),
    openQuestions: [...draft.openQuestions],
    conflictWarnings: [],
    status: draft.status,
    ...(draft.submittedCaseId ? { submittedCaseId: draft.submittedCaseId } : {}),
    ...(draft.submittedTicketId ? { submittedTicketId: draft.submittedTicketId } : {}),
    updatedAt: draft.updatedAt
  };
  return safe;
}

export interface V2TOrchestratorOptions {
  dataDir?: string;
  arbioDataDir?: string;
  providerConfig?: ProviderConfig;
  ticketingApiUrl?: string;
  ticketingApiToken?: string;
  allowLiveTriage?: boolean;
  /** Auto-run debounced background triage + ticket creation from guest speech (default true outside Vitest). */
  autoTriageEnabled?: boolean;
  autoTriageDebounceMs?: number;
  repository?: ContextRepository;
  onDraftChanged?: (sessionId: string, draft: CaseDraftSnapshot) => void;
  onTicketStatusChanged?: (sessionId: string, tickets: GuestTicketStatusView[]) => void;
  onTraceStep?: (sessionId: string, step: ExecutionTraceStep) => void;
  warn?: (message: string) => void;
  fetchImpl?: typeof fetch;
  /** When set (ARBIO_API_URL), the Arbio API is the system of record; the local store is a labelled demo/draft mirror. */
  arbioBridge?: ArbioBridge;
  tavilySearchImpl?: (
    config: { apiKey: string },
    query: string,
    options?: PublicWebSearchOptions
  ) => Promise<SourceReference[]>;
  tavilyExtractImpl?: (
    config: { apiKey: string },
    rawUrl: string,
    options?: PublicPageExtractOptions
  ) => Promise<SourceReference[]>;
}

export interface UpdateDraftInput {
  sessionId: string;
  unitId: string;
  reservationId?: string;
  summary?: string;
  category?: CaseCategory;
  facts?: Array<{
    key: string;
    value: string;
    source?: CaseFact['source'];
    transcriptItemId?: string;
  }>;
  replaceFacts?: boolean;
  attemptedSteps?: string[];
  openQuestions?: string[];
  readyToSubmit?: boolean;
}

export interface AddPhotoInput {
  sessionId: string;
  unitId: string;
  reservationId?: string;
  caption: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface SubmitDraftInput {
  sessionId: string;
  unitId: string;
  reservationId?: string;
  language: Language;
  transcript?: TranscriptTurn[];
  summary?: string;
  category?: CaseCategory;
  facts?: Array<{
    key: string;
    value: string;
    source?: CaseFact['source'];
  }>;
  replaceFacts?: boolean;
  attemptedSteps?: string[];
  situationId?: string;
  estimatedCostEur?: number;
  idempotencyKey?: string;
  /** When true (background auto-triage), merges guest-safe LLM-extracted facts back into the draft card. */
  mergeExtractedFacts?: boolean;
}

export interface SubmitDraftResult {
  draft: CaseDraftSnapshot;
  payload: CaseIntakePayload;
  ticket: ParentTicket;
  created: boolean;
  deduplicated: boolean;
  guestTicket: GuestTicketStatusView;
}

export interface TriggerProactiveOrSituationInput {
  sessionId?: string;
  signalId?: string;
  situationId?: string;
  idempotencyKey?: string;
}

export interface TriggerProactiveOrSituationResult {
  ticket: ParentTicket;
  case: GuestCase;
  created: boolean;
  deduplicated: boolean;
  correlated: boolean;
  signal?: ProactiveSignal;
  situation?: SituationRecord;
}

export interface ReplayTicketEventResult {
  ticket: ParentTicket;
  replayedEvent: TicketEvent | null;
  remainingEvents: number;
}

export interface V2TOrchestrator {
  readonly arbioOps: ArbioOpsStore;
  readonly triage: TriagePipeline;
  readonly tickets: TicketService;
  readonly playbooks: PlaybookEntry[];
  readonly arbioBridge: ArbioBridge | undefined;
  setBroadcasters(hooks: {
    onDraftChanged?: (sessionId: string, draft: CaseDraftSnapshot) => void;
    onTicketStatusChanged?: (sessionId: string, tickets: GuestTicketStatusView[]) => void;
    onTraceStep?: (sessionId: string, step: ExecutionTraceStep) => void;
    /** The Arbio API opened (or first linked) a real ticket for this conversation. */
    onArbioTicket?: (sessionId: string, ticketId: string) => void;
  }): void;
  recordTraceStep(step: ExecutionTraceStep): void;
  getSessionTrace(sessionId: string): ExecutionTraceStep[];
  emitHumanActionTrace(
    sessionId: string,
    nodeName: string,
    summary: string,
    status: ExecutionTraceStatus,
    input: unknown,
    output: unknown
  ): void;
  setRepository(repository: ContextRepository): void;
  listUnitsCatalog(): UnitSummary[];
  getOrCreateDraft(sessionId: string, unitId: string, reservationId?: string): CaseDraftSnapshot;
  updateDraft(input: UpdateDraftInput): CaseDraftSnapshot;
  /** Zero-latency background guest speech observer: keeps live case draft updated and auto-triages actionable issues off the audio hot-path. */
  observeGuestSpeech(sessionId: string, unitId: string, reservationId: string | undefined, text: string, language?: Language): void;
  /** Cleans up any pending background auto-triage timers on server shutdown. */
  dispose?(): void;
  /** Concise guest-safe ArbioOps excerpt fallback for units without a dedicated house-guide fixture. */
  searchGuestHouseExcerpts(unitId: string, query: string): SourceReference[];
  addPhoto(input: AddPhotoInput): Promise<{ draft: CaseDraftSnapshot; photo: CaseDraftSnapshot['photos'][number] }>;
  submitDraft(input: SubmitDraftInput): Promise<SubmitDraftResult>;
  getGuestTicketsForSession(unitId: string, reservationId?: string): GuestTicketStatusView[];
  executeVoiceTool(input: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
    request: VoiceToolRequest;
  }): Promise<VoiceToolResult>;
  triggerProactiveOrSituation(input: TriggerProactiveOrSituationInput): Promise<TriggerProactiveOrSituationResult>;
  replayTicketSituationEvent(
    ticketId: string,
    options?: { situationId?: string; eventIndex?: number; customText?: string; actor?: string }
  ): ReplayTicketEventResult;
  ingestPayload(payload: CaseIntakePayload): Promise<IngestResult>;
}

export function createV2TOrchestrator(options: V2TOrchestratorOptions = {}): V2TOrchestrator {
  const warn = options.warn ?? (() => undefined);
  const fetchImpl = options.fetchImpl ?? fetch;
  const tavilySearch = options.tavilySearchImpl ?? searchPublicWeb;
  const tavilyExtract = options.tavilyExtractImpl ?? extractPublicPage;

  const arbioOps = options.arbioDataDir
    ? createArbioOpsStore({ dataDir: options.arbioDataDir })
    : createArbioOpsStore({ dataset: getDefaultDataset() });

  const playbooks = loadDefaultPlaybooks();
  registerCodesFromSmartLocks(arbioOps.getDataset().smartLocks);

  const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
  const allowLiveCalls =
    options.allowLiveTriage !== undefined
      ? options.allowLiveTriage
      : isTestEnv
        ? process.env.ALLOW_LIVE_SMOKE_TESTS === 'true'
        : true;

  const triage = createTriagePipeline({
    backend: options.providerConfig?.systemOneBackend ?? 'auto',
    systemOneUrl: options.providerConfig?.systemOneUrl,
    systemOneApiKey: options.providerConfig?.systemOneApiKey,
    systemOneModel: options.providerConfig?.systemOneModel,
    googleApiKey: options.providerConfig?.googleApiKey,
    decisionModel: options.providerConfig?.decisionModel,
    fallbackDecisionModel: options.providerConfig?.supervisorModel,
    allowLiveCalls
  });

  const tickets = createTicketService({
    ...(options.dataDir ? { dataDir: join(options.dataDir, 'tickets') } : {})
  });

  let repository: ContextRepository | undefined = options.repository;
  let onDraftChanged = options.onDraftChanged;
  let onTicketStatusChanged = options.onTicketStatusChanged;
  let onTraceStep = options.onTraceStep;
  let onArbioTicket: (sessionId: string, ticketId: string) => void = () => undefined;
  /** Tickets already announced to the guest, per session (announce each real ticket once). */
  const announcedArbioTickets = new Map<string, Set<string>>();

  const drafts = new Map<string, CaseDraftSnapshot>();
  const photoBlobs = new Map<string, Map<string, { mimeType: string; base64Data: string }>>();
  const sessionTraces = new Map<string, ExecutionTraceStep[]>();

  function emitDraft(sessionId: string, draft: CaseDraftSnapshot): void {
    try {
      onDraftChanged?.(sessionId, structuredClone(draft));
    } catch {
      warn('Case draft broadcast callback failed.');
    }
  }

  function emitTicketStatus(sessionId: string, views: GuestTicketStatusView[]): void {
    try {
      onTicketStatusChanged?.(sessionId, structuredClone(views));
    } catch {
      warn('Ticket status broadcast callback failed.');
    }
  }

  function recordTraceStep(step: ExecutionTraceStep): void {
    if (!step.sessionId || !step.id) return;
    let list = sessionTraces.get(step.sessionId);
    if (!list) {
      if (sessionTraces.size >= MAX_TRACE_SESSIONS) {
        const oldest = sessionTraces.keys().next().value;
        if (oldest) sessionTraces.delete(oldest);
      }
      list = [];
      sessionTraces.set(step.sessionId, list);
    }
    const copy = structuredClone(step);
    const existingIdx = list.findIndex((existing) => existing.id === copy.id);
    if (existingIdx >= 0) {
      list[existingIdx] = copy;
    } else {
      list.push(copy);
      if (list.length > MAX_TRACE_STEPS_PER_SESSION) {
        list.splice(0, list.length - MAX_TRACE_STEPS_PER_SESSION);
      }
    }
  }

  function getSessionTrace(sessionId: string): ExecutionTraceStep[] {
    const list = sessionTraces.get(sessionId);
    return list ? structuredClone(list) : [];
  }

  function emitTraceStep(step: ExecutionTraceStep): void {
    recordTraceStep(step);
    try {
      onTraceStep?.(step.sessionId, structuredClone(step));
    } catch {
      warn('Execution trace broadcast callback failed.');
    }
  }

  function emitHumanActionTrace(
    sessionId: string,
    nodeName: string,
    summary: string,
    status: ExecutionTraceStatus,
    input: unknown,
    output: unknown
  ): void {
    if (!sessionId) return;
    const nowIso = new Date().toISOString();
    emitTraceStep({
      id: `trc_act_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      sessionId,
      stage: 'human-action',
      nodeName: clampShort(nodeName, 500) || 'Human Action',
      status,
      startedAt: nowIso,
      completedAt: nowIso,
      durationMs: 0,
      summary: clampShort(summary, 500) || 'Staff action recorded',
      input,
      output
    });
  }

  function buildTracedTriageContext(
    traceSessionId: string | undefined,
    stepId: string,
    params: Parameters<typeof buildTriageContext>[0]
  ): ReturnType<typeof buildTriageContext> {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const queryPreview = clampShort(params.issueText, 240);
    if (traceSessionId) {
      emitTraceStep({
        id: stepId,
        sessionId: traceSessionId,
        stage: 'context-enrich',
        nodeName: '4-Layer Arbio Context',
        status: 'running',
        startedAt,
        summary: `Enriching 4-layer Arbio context for ${params.unitId}…`,
        input: {
          unitId: params.unitId,
          ...(params.reservationId ? { reservationId: params.reservationId } : {}),
          query: queryPreview
        }
      });
    }
    const enriched = buildTriageContext(params);
    if (traceSessionId) {
      const completedMs = Date.now();
      const occ = enriched.context.buildingOccupancy;
      const conflictWarnings = enriched.context.conflictWarnings ?? [];
      const conflictCount = conflictWarnings.length;
      const occLabel = occ
        ? `${Math.round(occ.occupancyRate * 100)}%${occ.buildingFullNoRelocation ? ' (FULL)' : ''}`
        : 'n/a';
      emitTraceStep({
        id: stepId,
        sessionId: traceSessionId,
        stage: 'context-enrich',
        nodeName: '4-Layer Arbio Context',
        status: conflictCount > 0 ? 'warning' : 'ok',
        startedAt,
        completedAt: new Date(completedMs).toISOString(),
        durationMs: Math.max(0, completedMs - startedMs),
        summary: clampShort(
          `${enriched.city} · occupancy ${occLabel} · ${conflictCount} conflict(s)${
            enriched.context.estimatedCostEur !== undefined ? ` · est. ${enriched.context.estimatedCostEur} EUR` : ''
          }`,
          500
        ),
        provider: 'arbio-ops-4layer',
        input: {
          unitId: enriched.effectiveUnitId,
          ...(enriched.effectiveReservationId ? { reservationId: enriched.effectiveReservationId } : {}),
          query: queryPreview
        },
        output: {
          city: enriched.city,
          ...(occ ? { buildingOccupancy: occ } : {}),
          conflictCount,
          conflictWarnings,
          ...(enriched.context.ownerApprovalThresholdEur !== undefined
            ? { ownerApprovalThresholdEur: enriched.context.ownerApprovalThresholdEur }
            : {}),
          ...(enriched.context.ownerRequiresApprovalBeforeWork !== undefined
            ? { ownerRequiresApprovalBeforeWork: enriched.context.ownerRequiresApprovalBeforeWork }
            : {}),
          ...(enriched.context.estimatedCostEur !== undefined
            ? { estimatedCostEur: enriched.context.estimatedCostEur }
            : {}),
          onCallByTeam: enriched.context.onCallByTeam
        }
      });
    }
    return enriched;
  }

  async function runTracedTriageAndIntake(
    traceSessionId: string | undefined,
    ctxStepId: string,
    runId: string,
    triageInput: Parameters<TriagePipeline['run']>[0]
  ): Promise<{ payload: CaseIntakePayload; ingested: IngestResult }> {
    const s1StepId = `trc_s1_${runId}`;
    const fwStepId = `trc_fw_${runId}`;
    const tktStepId = `trc_tkt_${runId}`;

    const s1StartedMs = Date.now();
    const s1StartedAt = new Date(s1StartedMs).toISOString();
    const s1TraceInput = {
      language: triageInput.language,
      channel: triageInput.channel,
      transcriptTurns: triageInput.transcript.length,
      factCount: triageInput.facts?.length ?? 0
    };

    if (traceSessionId) {
      emitTraceStep({
        id: s1StepId,
        sessionId: traceSessionId,
        parentStepId: ctxStepId,
        stage: 'system-one',
        nodeName: 'System-1 Decision Engine (26 checks)',
        status: 'running',
        startedAt: s1StartedAt,
        summary: `Running 26 triage checks on ${s1TraceInput.transcriptTurns} turn(s) & ${s1TraceInput.factCount} fact(s)…`,
        input: s1TraceInput
      });
    }

    let payload: CaseIntakePayload;
    try {
      payload = await triage.run(triageInput);
    } catch (error) {
      if (traceSessionId) {
        const failedMs = Date.now();
        emitTraceStep({
          id: s1StepId,
          sessionId: traceSessionId,
          parentStepId: ctxStepId,
          stage: 'system-one',
          nodeName: 'System-1 Decision Engine (26 checks)',
          status: 'error',
          startedAt: s1StartedAt,
          completedAt: new Date(failedMs).toISOString(),
          durationMs: Math.max(0, failedMs - s1StartedMs),
          summary: 'System-1 triage pipeline failed',
          input: s1TraceInput,
          output: { error: 'triage_failed' }
        });
      }
      throw error;
    }

    const s1CompletedMs = Date.now();
    if (traceSessionId) {
      emitTraceStep({
        id: s1StepId,
        sessionId: traceSessionId,
        parentStepId: ctxStepId,
        stage: 'system-one',
        nodeName: 'System-1 Decision Engine (26 checks)',
        status: payload.needsHumanTriage ? 'warning' : 'ok',
        startedAt: s1StartedAt,
        completedAt: new Date(s1CompletedMs).toISOString(),
        durationMs: payload.triageProvenance?.latencyMs ?? Math.max(0, s1CompletedMs - s1StartedMs),
        ...(payload.triageProvenance?.live !== undefined ? { live: payload.triageProvenance.live } : {}),
        ...(payload.triageProvenance?.engine ? { provider: payload.triageProvenance.engine } : {}),
        ...(payload.triageProvenance?.model ? { model: payload.triageProvenance.model } : {}),
        summary: clampShort(
          `${payload.case.category} · ${payload.case.scope} · ${payload.case.urgency.level} · ${payload.subTicketDrafts.length} team(s)${
            payload.needsHumanTriage ? ' (needs human triage)' : ''
          }`,
          500
        ),
        input: s1TraceInput,
        output: {
          category: payload.case.category,
          scope: payload.case.scope,
          urgency: payload.case.urgency,
          guestImpact: payload.case.guestImpact,
          sentiment: payload.case.sentiment,
          resolvability: payload.case.resolvability,
          needsHumanTriage: payload.needsHumanTriage,
          subTicketTeams: payload.subTicketDrafts.map((s) => s.team)
        }
      });

      const fwIso = new Date().toISOString();
      const blockedSubTickets = payload.subTicketDrafts.filter((s) => s.blockedByKeys.length > 0);
      const blockedTeams = blockedSubTickets.map((s) => s.team);
      const allActions = [
        ...payload.case.proposedActions,
        ...payload.subTicketDrafts.flatMap((s) => s.proposedActions)
      ];
      const buildingFullNoRelocation = Boolean(payload.buildingOccupancy?.buildingFullNoRelocation);
      emitTraceStep({
        id: fwStepId,
        sessionId: traceSessionId,
        parentStepId: s1StepId,
        stage: 'policy-firewall',
        nodeName: 'Deterministic Policy Firewall',
        status: blockedSubTickets.length > 0 ? 'blocked' : 'ok',
        startedAt: fwIso,
        completedAt: fwIso,
        durationMs: 0,
        live: false,
        provider: 'deterministic-policy-firewall',
        summary: clampShort(
          blockedSubTickets.length > 0
            ? `Blocked ${blockedTeams.join(', ')} pending approval · ${payload.case.urgency.baseLevel} → ${payload.case.urgency.level}`
            : `Policy checks passed · ${payload.case.urgency.baseLevel} → ${payload.case.urgency.level} (${allActions.length} action(s))`,
          500
        ),
        input: {
          baseUrgency: payload.case.urgency.baseLevel,
          buildingFullNoRelocation
        },
        output: {
          finalUrgency: payload.case.urgency.level,
          modifiers: payload.case.urgency.modifiers,
          reason: payload.case.urgency.reason,
          blockedTeams,
          clampedActions: allActions.map((a) => ({ type: a.type, risk: a.risk, team: a.team }))
        }
      });
    }

    const tktStartedMs = Date.now();
    const tktStartedAt = new Date(tktStartedMs).toISOString();
    const tktTraceInput = { idempotencyKey: payload.idempotencyKey, caseId: payload.case.id };
    if (traceSessionId) {
      emitTraceStep({
        id: tktStepId,
        sessionId: traceSessionId,
        parentStepId: fwStepId,
        stage: 'ticket-intake',
        nodeName: 'Parent + Baby Ticket Intake',
        status: 'running',
        startedAt: tktStartedAt,
        summary: `Ingesting case ${payload.case.id} into ticketing core…`,
        input: tktTraceInput
      });
    }

    let ingested: IngestResult;
    try {
      ingested = await ingestPayload(payload);
    } catch (error) {
      if (traceSessionId) {
        const failedMs = Date.now();
        emitTraceStep({
          id: tktStepId,
          sessionId: traceSessionId,
          parentStepId: fwStepId,
          stage: 'ticket-intake',
          nodeName: 'Parent + Baby Ticket Intake',
          status: 'error',
          startedAt: tktStartedAt,
          completedAt: new Date(failedMs).toISOString(),
          durationMs: Math.max(0, failedMs - tktStartedMs),
          summary: `Ticket intake failed for case ${payload.case.id}`,
          input: tktTraceInput,
          output: { error: 'ticket_intake_failed' }
        });
      }
      throw error;
    }

    if (traceSessionId) {
      const tktCompletedMs = Date.now();
      const ticket = ingested.ticket;
      emitTraceStep({
        id: tktStepId,
        sessionId: traceSessionId,
        parentStepId: fwStepId,
        stage: 'ticket-intake',
        nodeName: 'Parent + Baby Ticket Intake',
        status: 'ok',
        startedAt: tktStartedAt,
        completedAt: new Date(tktCompletedMs).toISOString(),
        durationMs: Math.max(0, tktCompletedMs - tktStartedMs),
        provider: options.ticketingApiUrl ? 'ticketing-api' : 'local-ticket-service',
        summary: clampShort(
          `${ingested.deduplicated ? 'Deduplicated' : ingested.created ? 'Created' : 'Updated'} ${ticket.id} (${ticket.urgency.level}) · ${ticket.subTickets.length} baby ticket(s)`,
          500
        ),
        input: tktTraceInput,
        output: {
          ticketId: ticket.id,
          created: ingested.created,
          deduplicated: ingested.deduplicated,
          scope: ticket.scope,
          urgency: ticket.urgency.level,
          ...(ticket.dueBy ? { dueBy: ticket.dueBy } : {}),
          subTickets: ticket.subTickets.map((s) => ({
            id: s.id,
            team: s.team,
            ...(s.owner ? { owner: s.owner } : {}),
            status: s.status,
            blockedByIds: s.blockedByIds
          }))
        }
      });
    }

    return { payload, ingested };
  }

  function resolveCanonicalUnit(unitId: string): {
    effectiveUnitId: string;
    city: string;
    propertyName?: string;
    buildingName?: string;
  } {
    const hierarchy = arbioOps.resolveUnitHierarchy(unitId);
    if (!hierarchy) {
      return { effectiveUnitId: unitId, city: 'Berlin' };
    }
    return {
      effectiveUnitId: hierarchy.unit.resourceId,
      city: hierarchy.city.city,
      propertyName: hierarchy.propertyName,
      buildingName: hierarchy.buildingName
    };
  }

  function getUnitScopedStay(
    unitId: string,
    reservationId: string | undefined,
    asOfIso?: string
  ) {
    const resolvedUnitId = arbioOps.resolveUnitId(unitId);
    if (reservationId) {
      const byRes = arbioOps.getStayStatus({ reservationId }, 'guest', asOfIso);
      if (byRes) {
        if (resolvedUnitId && byRes.unitId === resolvedUnitId) {
          return byRes;
        }
        // Cross-unit reservation mismatch: never return another unit's stay.
        return resolvedUnitId
          ? arbioOps.getStayStatus({ unitId: resolvedUnitId }, 'guest', asOfIso)
          : null;
      }
    }
    return resolvedUnitId
      ? arbioOps.getStayStatus({ unitId: resolvedUnitId }, 'guest', asOfIso)
      : null;
  }

  function buildTriageContext(params: {
    unitId: string;
    reservationId?: string;
    issueText: string;
    situationId?: string;
    estimatedCostEur?: number;
    extraStaffNotes?: string[];
    extraEvidenceRefs?: string[];
  }): {
    context: TriageContext;
    effectiveUnitId: string;
    effectiveReservationId?: string;
    city: string;
    asOfIso: string;
  } {
    const asOfIso = arbioOps.getSnapshotTime();
    const asOfDate = asOfIso.slice(0, 10);
    const resolved = resolveCanonicalUnit(params.unitId);
    const { effectiveUnitId, city, propertyName, buildingName } = resolved;

    const stay = getUnitScopedStay(effectiveUnitId, params.reservationId, asOfIso);
    const effectiveReservationId = stay?.reservation?.reservationId ?? params.reservationId;

    const occupancyFrom = stay?.reservation
      ? stay.reservation.arrivalDate > asOfDate
        ? stay.reservation.arrivalDate
        : asOfDate
      : undefined;
    const occupancyTo =
      stay?.reservation && occupancyFrom && stay.reservation.departureDate > occupancyFrom
        ? stay.reservation.departureDate
        : undefined;

    const buildingOccupancy =
      arbioOps.getBuildingOccupancy(effectiveUnitId, {
        asOf: asOfIso,
        ...(stay?.reservation
          ? {
              from: occupancyFrom,
              ...(occupancyTo ? { to: occupancyTo } : {}),
              guestCount: stay.reservation.guestCount,
              pets: stay.reservation.pets
            }
          : {})
      }) ?? undefined;

    const conflictWarnings = arbioOps.detectConflicts(effectiveUnitId, asOfIso);
    const ownerConstraints = arbioOps.getOwnerConstraints(effectiveUnitId);
    const primaryOwner = ownerConstraints[0];

    const onCallByTeam: Partial<Record<Team, OnCallShiftInfo>> = {};
    for (const team of teamSchema.options) {
      const assignee = arbioOps.resolveOnCallAssignee(team, city, asOfIso);
      onCallByTeam[team] = {
        owner: assignee.name,
        shiftStatus: assignee.shiftStatus,
        note: assignee.contactNote
      };
    }

    const staffNotes: string[] = [...(params.extraStaffNotes ?? [])];
    const evidenceRefs: string[] = [...(params.extraEvidenceRefs ?? [])];

    if (primaryOwner) {
      staffNotes.push(primaryOwner.summary);
      evidenceRefs.push(primaryOwner.source);
    }

    let estimatedCostEur = params.estimatedCostEur;
    if (estimatedCostEur === undefined) {
      const inferred = inferEstimatedCostFromUnitEmails(arbioOps, effectiveUnitId, params.issueText);
      if (inferred) {
        estimatedCostEur = inferred.amountEur;
        staffNotes.push(`Matching quote email "${inferred.subject}" (${inferred.amountEur} EUR).`);
        evidenceRefs.push(`email:${inferred.emailId}`);
      }
    }

    const matchedSituation = params.situationId
      ? arbioOps.getSituation(params.situationId) ?? undefined
      : matchSituationForUnit(arbioOps, effectiveUnitId, effectiveReservationId, params.issueText);

    const staySummary = stay?.reservation
      ? `Guest ${stay.reservation.guestFirstName}, ${stay.reservation.arrivalDate} to ${stay.reservation.departureDate}, ${stay.reservation.guestCount} guest(s)`
      : undefined;

    const nextCheckInIso = stay?.nextArrival
      ? `${stay.nextArrival.arrivalDate}T${stay.nextArrival.checkInTime || '15:00'}:00+01:00`
      : undefined;

    const stayCheckOutIso = stay?.reservation
      ? `${stay.reservation.departureDate}T${stay.reservation.checkOutTime || '11:00'}:00+01:00`
      : undefined;

    const ownerDisplay = primaryOwner
      ? primaryOwner.contactPerson
        ? `${primaryOwner.ownerName} (${primaryOwner.contactPerson})`
        : primaryOwner.ownerName
      : undefined;

    const context: TriageContext = {
      ...(buildingOccupancy ? { buildingOccupancy } : {}),
      conflictWarnings,
      ...(ownerDisplay ? { ownerName: ownerDisplay } : {}),
      ...(primaryOwner?.email ? { ownerEmail: primaryOwner.email } : {}),
      ...(primaryOwner?.phone ? { ownerPhone: primaryOwner.phone } : {}),
      ...(primaryOwner?.repairApprovalThresholdEur !== undefined
        ? { ownerApprovalThresholdEur: primaryOwner.repairApprovalThresholdEur }
        : {}),
      ...(primaryOwner ? { ownerRequiresApprovalBeforeWork: primaryOwner.requiresPreWorkConsent } : {}),
      ...(estimatedCostEur !== undefined ? { estimatedCostEur } : {}),
      onCallByTeam,
      playbooks,
      ...(matchedSituation ? { situationId: matchedSituation.id } : params.situationId ? { situationId: params.situationId } : {}),
      ...(staySummary ? { staySummary } : {}),
      ...(nextCheckInIso ? { nextCheckInIso } : {}),
      ...(stayCheckOutIso ? { stayCheckOutIso } : {}),
      ...(propertyName ? { propertyName } : {}),
      ...(buildingName ? { buildingName } : {}),
      ...(staffNotes.length > 0 ? { staffNotes } : {}),
      ...(evidenceRefs.length > 0 ? { evidenceRefs } : {})
    };

    return { context, effectiveUnitId, effectiveReservationId, city, asOfIso };
  }

  function getOrCreateDraft(sessionId: string, unitId: string, reservationId?: string): CaseDraftSnapshot {
    const existing = drafts.get(sessionId);
    if (existing) {
      return structuredClone(existing);
    }

    const asOfIso = arbioOps.getSnapshotTime();
    const resolved = resolveCanonicalUnit(unitId);
    const stay = getUnitScopedStay(resolved.effectiveUnitId, reservationId, asOfIso);
    const effectiveReservationId = reservationId ?? stay?.reservation?.reservationId;
    const buildingOccupancy = arbioOps.getBuildingOccupancy(resolved.effectiveUnitId, { asOf: asOfIso }) ?? undefined;
    const conflictWarnings = arbioOps.detectConflicts(resolved.effectiveUnitId, asOfIso);

    const draft: CaseDraftSnapshot = caseDraftSnapshotSchema.parse({
      sessionId,
      unitId,
      ...(effectiveReservationId ? { reservationId: effectiveReservationId } : {}),
      summary: '',
      facts: [],
      attemptedSteps: [],
      photos: [],
      openQuestions: [],
      ...(buildingOccupancy ? { buildingOccupancy } : {}),
      conflictWarnings,
      status: 'collecting',
      updatedAt: new Date().toISOString()
    });

    if (drafts.size >= MAX_DRAFTS_IN_MEMORY) {
      const oldest = drafts.keys().next().value;
      if (oldest) {
        drafts.delete(oldest);
        photoBlobs.delete(oldest);
      }
    }
    drafts.set(sessionId, draft);
    return structuredClone(draft);
  }

  function updateDraft(input: UpdateDraftInput): CaseDraftSnapshot {
    const current = getOrCreateDraft(input.sessionId, input.unitId, input.reservationId);

    if (input.summary !== undefined) {
      current.summary = clampLong(input.summary, 4_000);
    }
    if (input.category !== undefined) {
      current.category = input.category;
    }

    if (input.replaceFacts === true && input.facts !== undefined) {
      const nextFacts: CaseFact[] = [];
      const seenKeys = new Set<string>();
      for (const incoming of input.facts) {
        const cleanKey = clampShort(incoming.key, 60);
        const cleanValue = clampShort(incoming.value, 500);
        if (!cleanKey || !cleanValue) continue;
        const normalizedKey = cleanKey.toLowerCase();
        const nextFact: CaseFact = {
          key: cleanKey,
          value: cleanValue,
          source: incoming.source ?? 'guest-said',
          ...(incoming.transcriptItemId ? { transcriptItemId: incoming.transcriptItemId } : {})
        };
        if (seenKeys.has(normalizedKey)) {
          const idx = nextFacts.findIndex((f) => f.key.toLowerCase() === normalizedKey);
          if (idx >= 0) nextFacts[idx] = nextFact;
        } else if (nextFacts.length < 60) {
          seenKeys.add(normalizedKey);
          nextFacts.push(nextFact);
        }
      }
      current.facts = nextFacts;
    } else if (input.facts && input.facts.length > 0) {
      const facts = [...current.facts];
      for (const incoming of input.facts) {
        const cleanKey = clampShort(incoming.key, 60);
        const cleanValue = clampShort(incoming.value, 500);
        if (!cleanKey || !cleanValue) continue;
        const normalizedKey = cleanKey.toLowerCase();
        const existingIdx = facts.findIndex((f) => f.key.toLowerCase() === normalizedKey);
        const nextFact: CaseFact = {
          key: cleanKey,
          value: cleanValue,
          source: incoming.source ?? 'guest-said',
          ...(incoming.transcriptItemId ? { transcriptItemId: incoming.transcriptItemId } : {})
        };
        if (existingIdx >= 0) {
          const prev = facts[existingIdx]!;
          nextFact.supersedes = prev.key;
          facts[existingIdx] = nextFact;
        } else if (facts.length < 60) {
          facts.push(nextFact);
        }
      }
      current.facts = facts;
    }

    if (input.attemptedSteps && input.attemptedSteps.length > 0) {
      const seen = new Set(current.attemptedSteps.map((s) => s.toLowerCase()));
      const merged = [...current.attemptedSteps];
      for (const rawStep of input.attemptedSteps) {
        const step = clampShort(rawStep, 500);
        if (!step || seen.has(step.toLowerCase())) continue;
        seen.add(step.toLowerCase());
        if (merged.length < 20) merged.push(step);
      }
      current.attemptedSteps = merged;
    }

    if (input.openQuestions !== undefined) {
      current.openQuestions = input.openQuestions
        .map((q) => clampShort(q, 500))
        .filter((q) => q.length > 0)
        .slice(0, 10);
    }

    if (input.readyToSubmit === true && current.status === 'collecting') {
      current.status = 'ready-for-review';
    }

    current.updatedAt = new Date().toISOString();
    const validated = caseDraftSnapshotSchema.parse(current);
    drafts.set(input.sessionId, validated);
    emitDraft(input.sessionId, validated);
    return structuredClone(validated);
  }

  async function addPhoto(
    input: AddPhotoInput
  ): Promise<{ draft: CaseDraftSnapshot; photo: CaseDraftSnapshot['photos'][number] }> {
    const current = getOrCreateDraft(input.sessionId, input.unitId, input.reservationId);
    if (current.photos.length >= 10) {
      throw new TicketError('Maximum of 10 photos per case draft exceeded.', {
        code: 'PHOTO_LIMIT_EXCEEDED',
        httpStatus: 400
      });
    }

    const photoId = `pht_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const cleanCaption = clampShort(input.caption || 'Guest uploaded photo', 500);
    const base64Data = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength).toString('base64');
    const resolved = resolveCanonicalUnit(input.unitId);

    const analysis = await triage.analyzePhoto({
      id: photoId,
      caption: cleanCaption,
      mimeType: input.mimeType,
      base64Data,
      unitContext: `${resolved.effectiveUnitId} (${resolved.city})`
    });

    const photoEntry: CaseDraftSnapshot['photos'][number] = {
      id: photoId,
      caption: cleanCaption,
      aiObservation: clampShort(analysis.aiObservation, 500)
    };

    current.photos = [...current.photos, photoEntry];
    current.updatedAt = new Date().toISOString();

    let sessionBlobs = photoBlobs.get(input.sessionId);
    if (!sessionBlobs) {
      sessionBlobs = new Map();
      photoBlobs.set(input.sessionId, sessionBlobs);
    }
    sessionBlobs.set(photoId, { mimeType: input.mimeType, base64Data });

    const validated = caseDraftSnapshotSchema.parse(current);
    drafts.set(input.sessionId, validated);
    emitDraft(input.sessionId, validated);
    return { draft: structuredClone(validated), photo: structuredClone(photoEntry) };
  }

  async function forwardToArbio(payload: CaseIntakePayload): Promise<void> {
    const bridge = options.arbioBridge;
    const sessionId = payload.case.sessionId;
    if (!bridge || !sessionId) return;
    try {
      const result = await bridge.sendGuestCase(sessionId, payload);
      const ticketId = result?.ticketId;
      if (ticketId) {
        const seen = announcedArbioTickets.get(sessionId) ?? new Set<string>();
        if (!seen.has(ticketId)) {
          seen.add(ticketId);
          announcedArbioTickets.set(sessionId, seen);
          onArbioTicket(sessionId, ticketId);
        }
      }
    } catch {
      warn('Arbio intake (guest-case) failed; the case stays only in the local draft mirror.');
    }
  }

  async function ingestPayload(payload: CaseIntakePayload): Promise<IngestResult> {
    const local = await ingestPayloadLocal(payload);
    await forwardToArbio(payload);
    return local;
  }

  async function ingestPayloadLocal(payload: CaseIntakePayload): Promise<IngestResult> {
    if (options.ticketingApiUrl) {
      const targetUrl = `${options.ticketingApiUrl.replace(/\/+$/, '')}/api/cases`;
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (options.ticketingApiToken) {
        headers['authorization'] = `Bearer ${options.ticketingApiToken}`;
      }
      try {
        const response = await fetchImpl(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(TICKETING_HTTP_TIMEOUT_MS)
        });
        if (response.ok) {
          const rawText = await readBoundedUtf8Response(response, MAX_TICKETING_RESPONSE_BYTES);
          if (rawText === null) {
            warn('Remote ticketing API response exceeded 256 KB limit; falling back to local TicketService.');
          } else {
            const body = JSON.parse(rawText) as {
              ticket?: unknown;
              created?: unknown;
              deduplicated?: unknown;
            };
            const parsedTicket = parentTicketSchema.safeParse(body.ticket);
            if (parsedTicket.success) {
              return {
                ticket: parsedTicket.data,
                case: payload.case,
                created: Boolean(body.created),
                deduplicated: Boolean(body.deduplicated),
                correlated: false
              };
            }
            warn('Remote ticketing API returned invalid ticket payload; falling back to local TicketService.');
          }
        } else {
          warn(`Remote ticketing API returned HTTP ${response.status}; falling back to local TicketService.`);
        }
      } catch {
        warn('Remote ticketing API unreachable; falling back to local TicketService.');
      }

      const fallbackPayload: CaseIntakePayload = {
        ...payload,
        sourceSummary: clampLong(
          `${payload.sourceSummary ?? payload.case.summary} [Fallback: remote TICKETING_API_URL unavailable; persisted in local TicketService.]`
        )
      };
      return tickets.ingestCase(fallbackPayload);
    }

    return tickets.ingestCase(payload);
  }

  function getGuestTicketsForSession(unitId: string, reservationId?: string): GuestTicketStatusView[] {
    const canonicalUnitId = arbioOps.resolveUnitId(unitId) ?? unitId;
    const views = tickets.getGuestTicketViews({
      ...(reservationId ? { reservationId } : {}),
      unitId: canonicalUnitId
    });
    if (views.length > 0 || canonicalUnitId === unitId) {
      return views.map(sanitizeGuestTicketView);
    }
    return tickets
      .getGuestTicketViews({
        ...(reservationId ? { reservationId } : {}),
        unitId
      })
      .map(sanitizeGuestTicketView);
  }

  async function submitDraft(input: SubmitDraftInput): Promise<SubmitDraftResult> {
    const updatedDraft =
      input.summary !== undefined ||
      input.category !== undefined ||
      (input.replaceFacts === true && input.facts !== undefined) ||
      (input.facts && input.facts.length > 0) ||
      (input.attemptedSteps && input.attemptedSteps.length > 0)
        ? updateDraft({
            sessionId: input.sessionId,
            unitId: input.unitId,
            reservationId: input.reservationId,
            summary: input.summary,
            category: input.category,
            facts: input.facts,
            replaceFacts: input.replaceFacts,
            attemptedSteps: input.attemptedSteps
          })
        : getOrCreateDraft(input.sessionId, input.unitId, input.reservationId);

    const transcript: TranscriptTurn[] = [...(input.transcript ?? [])];
    if (updatedDraft.summary.trim().length > 0) {
      const alreadyMentioned = transcript.some((t) =>
        t.text.toLowerCase().includes(updatedDraft.summary.trim().slice(0, 60).toLowerCase())
      );
      if (!alreadyMentioned) {
        transcript.push({
          speaker: 'guest',
          text: updatedDraft.summary.trim(),
          timestamp: updatedDraft.updatedAt
        });
      }
    }
    if (transcript.length === 0) {
      const factSummary = updatedDraft.facts.map((f) => `${f.key}: ${f.value}`).join('; ');
      transcript.push({
        speaker: 'guest',
        text: factSummary || 'Guest submitted a support request from the apartment.',
        timestamp: updatedDraft.updatedAt
      });
    }

    const issueText = [
      updatedDraft.summary,
      ...updatedDraft.facts.map((f) => `${f.key} ${f.value}`),
      ...transcript.map((t) => t.text)
    ].join('\n');

    const runId = randomUUID().replace(/-/g, '').slice(0, 12);
    const ctxStepId = `trc_ctx_${runId}`;
    const enriched = buildTracedTriageContext(input.sessionId, ctxStepId, {
      unitId: input.unitId,
      reservationId: input.reservationId ?? updatedDraft.reservationId,
      issueText,
      situationId: input.situationId,
      estimatedCostEur: input.estimatedCostEur
    });

    const sessionBlobs = photoBlobs.get(input.sessionId);
    const photos: CasePhotoInput[] = updatedDraft.photos.map((p) => {
      const blob = sessionBlobs?.get(p.id);
      return {
        id: p.id,
        caption: p.caption,
        ...(p.aiObservation ? { aiObservation: p.aiObservation } : {}),
        ...(blob ? { mimeType: blob.mimeType, base64Data: blob.base64Data } : {})
      };
    });

    const idempotencyKey =
      input.idempotencyKey ??
      `v2t-${input.sessionId}-${createHash('sha256')
        .update(
          JSON.stringify({
            unitId: enriched.effectiveUnitId,
            summary: updatedDraft.summary,
            facts: updatedDraft.facts,
            attemptedSteps: updatedDraft.attemptedSteps,
            photoIds: updatedDraft.photos.map((p) => p.id)
          })
        )
        .digest('hex')
        .slice(0, 12)}`;

    const { payload, ingested } = await runTracedTriageAndIntake(input.sessionId, ctxStepId, runId, {
      idempotencyKey,
      sessionId: input.sessionId,
      unitId: enriched.effectiveUnitId,
      ...(enriched.effectiveReservationId ? { reservationId: enriched.effectiveReservationId } : {}),
      city: enriched.city,
      language: normalizeCaseLanguage(input.language),
      channel: 'voice',
      reporter: 'guest',
      transcript,
      facts: updatedDraft.facts,
      attemptedSteps: updatedDraft.attemptedSteps,
      photos,
      localTimeIso: enriched.asOfIso,
      context: enriched.context
    });

    updatedDraft.category = payload.case.category;
    updatedDraft.urgency = payload.case.urgency;
    if (payload.buildingOccupancy) {
      updatedDraft.buildingOccupancy = payload.buildingOccupancy;
    }
    updatedDraft.conflictWarnings = payload.conflictWarnings;
    // Merge structured guest-safe facts discovered by System-1 / Case Extractor only during background auto-triage
    if (input.mergeExtractedFacts === true && payload.case.facts.length > 0) {
      const mergedFacts = [...updatedDraft.facts];
      for (const extracted of payload.case.facts) {
        if (extracted.source === 'staff') continue;
        const normKey = extracted.key.toLowerCase();
        const existingIdx = mergedFacts.findIndex((f) => f.key.toLowerCase() === normKey);
        if (existingIdx >= 0) {
          mergedFacts[existingIdx] = { ...extracted };
        } else if (mergedFacts.length < 60) {
          mergedFacts.push({ ...extracted });
        }
      }
      updatedDraft.facts = mergedFacts;
    }
    updatedDraft.status = 'submitted';
    updatedDraft.submittedCaseId = payload.case.id;
    updatedDraft.submittedTicketId = ingested.ticket.id;
    if (!updatedDraft.summary.trim()) {
      // NEVER copy staff-enriched payload.case.summary into the guest-facing draft summary.
      updatedDraft.summary = buildGuestSafeSummary(updatedDraft, transcript);
    }
    updatedDraft.updatedAt = new Date().toISOString();

    const savedDraft = caseDraftSnapshotSchema.parse(updatedDraft);
    drafts.set(input.sessionId, savedDraft);

    const guestTickets = getGuestTicketsForSession(
      enriched.effectiveUnitId,
      enriched.effectiveReservationId
    );
    const rawFallbackGuestTicket: GuestTicketStatusView = {
      ticketId: ingested.ticket.id,
      title: ingested.ticket.title,
      status: ingested.ticket.status,
      urgencyLevel: ingested.ticket.urgency.level,
      guestStatus: ingested.ticket.guestStatus,
      updatedAt: ingested.ticket.updatedAt,
      ...(ingested.ticket.dueBy ? { dueBy: ingested.ticket.dueBy } : {}),
      visibleEvents: ingested.ticket.timeline.filter((e) => e.guestVisible === true)
    };
    const rawGuestTicket =
      tickets.getGuestTicketViews({ ticketId: ingested.ticket.id })[0] ??
      guestTickets[0] ??
      rawFallbackGuestTicket;
    const guestTicket = sanitizeGuestTicketView(rawGuestTicket);

    emitDraft(input.sessionId, savedDraft);
    emitTicketStatus(input.sessionId, guestTickets.length > 0 ? guestTickets : [guestTicket]);

    return {
      draft: structuredClone(savedDraft),
      payload,
      ticket: ingested.ticket,
      created: ingested.created,
      deduplicated: ingested.deduplicated,
      guestTicket
    };
  }

  async function executeVoiceTool(input: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
    request: VoiceToolRequest;
  }): Promise<VoiceToolResult> {
    const { name, args } = input.request;

    if (name === 'get_unit_context' || name === 'get_house_context') {
      const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!query) {
        return {
          status: 'error',
          retryable: false,
          message: 'Please provide a concise query for unit information.'
        };
      }

      const sources: SourceReference[] = [];
      const seenIds = new Set<string>();

      if (repository) {
        try {
          const repoSources = await repository.search(query, input.unitId);
          for (const src of repoSources) {
            // Strictly guest-disclosable unit house facts ONLY; never staff-private.
            if (src.unitId !== input.unitId) continue;
            if (!src.maySpeak && !src.mayDisplay) continue;
            if (src.kind !== 'house') continue;
            if (!src.maySpeak || seenIds.has(src.id)) continue;
            seenIds.add(src.id);
            sources.push(src);
            if (sources.length >= 3) break;
          }
        } catch {
          // Non-fatal: still serve ArbioOps guest-safe context if available
        }
      }

      // If this unit has its own dedicated house-guide fixture (e.g. kastanienhof-3b) and we already found
      // authoritative matches, do NOT pollute the response with another unit's aliased JSON dump.
      const isNonArbioFixtureUnit =
        input.unitId === 'kastanienhof-3b' || input.unitId === 'demo-unit-01';
      const guestCtx = isNonArbioFixtureUnit && sources.length > 0
        ? null
        : arbioOps.getUnitContext(input.unitId, 'guest', query);

      if (guestCtx) {
        const rankedArticles = guestCtx.knowledgeArticles
          .filter((a) => (a.relevanceScore ?? 0) > 0)
          .slice(0, 3);
        for (const art of rankedArticles) {
          if (sources.length >= 4 || seenIds.has(art.resourceId)) continue;
          seenIds.add(art.resourceId);
          sources.push({
            id: art.resourceId,
            title: art.title,
            unitId: input.unitId,
            version: 'arbio-ops-guest-v1',
            excerpt: clampShort(art.body, 500),
            kind: 'house',
            maySpeak: true,
            mayDisplay: true
          });
        }
      }

      if (!guestCtx && sources.length === 0) {
        return {
          status: 'not_found',
          retryable: false,
          message: 'No approved apartment fact matched this query. Do not guess.',
          sources: []
        };
      }

      const data: Record<string, unknown> = guestCtx
        ? {
            unitName: guestCtx.unitName,
            propertyName: guestCtx.propertyName,
            city: guestCtx.city,
            checkInTime: guestCtx.checkInTime,
            checkOutTime: guestCtx.checkOutTime,
            ...(guestCtx.wifi ? { wifi: { ssid: guestCtx.wifi.ssid, password: guestCtx.wifi.password, routerLocation: guestCtx.wifi.routerLocation, instructions: guestCtx.wifi.instructions } } : {}),
            ...(guestCtx.houseRules.quietHours ? { quietHours: guestCtx.houseRules.quietHours } : {}),
            petsPolicy: guestCtx.houseRules.petsPolicy,
            facilities: guestCtx.facilities,
            technicalGuidance: {
              ...(guestCtx.technicalGuidance.heating ? { heating: guestCtx.technicalGuidance.heating } : {}),
              ...(guestCtx.technicalGuidance.boiler ? { boiler: guestCtx.technicalGuidance.boiler } : {}),
              ...(guestCtx.technicalGuidance.electrical ? { electrical: guestCtx.technicalGuidance.electrical } : {})
            },
            equipment: guestCtx.equipment.slice(0, 8).map((eq) => ({
              name: eq.name,
              location: eq.location,
              status: eq.status
            })),
            accessSteps: guestCtx.accessSteps.slice(0, 5).map((step) => ({
              order: step.order,
              name: step.name,
              instructions: step.instructions.join(' ')
            })),
            nearby: guestCtx.nearby.slice(0, 5).map((n) => `${n.title}: ${n.description}`)
          }
        : {};

      return {
        status: 'ok',
        retryable: false,
        message: 'Approved guest-safe apartment information found. Answer only from these details.',
        ...(Object.keys(data).length > 0 ? { data } : {}),
        sources
      };
    }

    if (name === 'get_stay_status') {
      const stay = getUnitScopedStay(input.unitId, input.reservationId);
      if (!stay) {
        return {
          status: 'not_found',
          retryable: false,
          message: 'No active stay status was found for this apartment.'
        };
      }
      return {
        status: 'ok',
        retryable: false,
        message: 'Guest-safe stay status loaded.',
        data: {
          unitName: stay.unitName,
          hasActiveOrUpcomingReservation: stay.hasActiveOrUpcomingReservation,
          reservation: stay.reservation,
          nextArrival: stay.nextArrival,
          openJobs: stay.openJobs,
          accessCodeStatus: redactCodesDeep(stay.accessCodeStatus)
        }
      };
    }

    if (name === 'get_ticket_status' && options.arbioBridge) {
      const bridge = options.arbioBridge;
      if (!bridge.isVerified(input.sessionId)) {
        return {
          status: 'not_found',
          retryable: false,
          message:
            'This conversation is not verified yet, so ticket details cannot be shared. Offer to pass the problem on, and ask for the booking reference (or arrival date and surname) if the guest wants an update.'
        };
      }
      try {
        const st = await bridge.status(input.sessionId);
        if (!st) return { status: 'not_found', retryable: false, message: 'No status is available for this stay right now.' };
        const spoken = speakableStatus(st);
        return {
          status: spoken.lines.length > 0 ? 'ok' : 'not_found',
          retryable: false,
          message:
            spoken.lines.length > 0
              ? 'Read these status lines to the guest as they are. Do not promise anything beyond them.'
              : 'There is nothing new to report for this stay yet.',
          data: { statusLines: spoken.lines, backupAccess: spoken.backupCodeReady ? backupAccessReply(true) : null }
        };
      } catch {
        return { status: 'error', retryable: false, message: 'Status is temporarily unavailable; say the team has it and will update the app.' };
      }
    }

    if (name === 'get_ticket_status') {
      const views = getGuestTicketsForSession(input.unitId, input.reservationId);
      if (views.length === 0) {
        return {
          status: 'not_found',
          retryable: false,
          message: 'There are currently no open support tickets for this stay.',
          data: { tickets: [] }
        };
      }
      return {
        status: 'ok',
        retryable: false,
        message: `Found ${views.length} guest-visible support ticket(s).`,
        data: {
          tickets: views.slice(0, 5).map((t) => ({
            ticketId: t.ticketId,
            title: t.title,
            status: t.status,
            urgencyLevel: t.urgencyLevel,
            guestStatus: t.guestStatus,
            updatedAt: t.updatedAt,
            ...(t.dueBy ? { dueBy: t.dueBy } : {}),
            latestUpdates: t.visibleEvents.slice(-3).map((e) => e.text)
          }))
        }
      };
    }

    if (name === 'capture_case_update') {
      const summary = typeof args['summary'] === 'string' ? args['summary'] : undefined;
      const rawCategory = typeof args['category'] === 'string' ? args['category'].trim() : undefined;
      const parsedCat = rawCategory ? caseCategorySchema.safeParse(rawCategory) : undefined;
      const rawFacts = Array.isArray(args['facts']) ? args['facts'] : undefined;
      const facts = rawFacts
        ?.filter(
          (entry): entry is { key: string; value: string } =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof (entry as Record<string, unknown>)['key'] === 'string' &&
            typeof (entry as Record<string, unknown>)['value'] === 'string'
        )
        .map((entry) => ({ key: entry.key, value: entry.value, source: 'guest-said' as const }));
      const attemptedSteps = Array.isArray(args['attemptedSteps'])
        ? args['attemptedSteps'].filter((s): s is string => typeof s === 'string')
        : undefined;
      const readyToSubmit = typeof args['readyToSubmit'] === 'boolean' ? args['readyToSubmit'] : undefined;
      const submitNow = args['submitNow'] === true;

      const updated = updateDraft({
        sessionId: input.sessionId,
        unitId: input.unitId,
        reservationId: input.reservationId,
        ...(summary !== undefined ? { summary } : {}),
        ...(parsedCat?.success ? { category: parsedCat.data } : {}),
        ...(facts && facts.length > 0 ? { facts } : {}),
        ...(attemptedSteps && attemptedSteps.length > 0 ? { attemptedSteps } : {}),
        ...(readyToSubmit !== undefined ? { readyToSubmit } : {})
      });

      if (submitNow) {
        const stay = getUnitScopedStay(input.unitId, input.reservationId);
        const prefLang = normalizeCaseLanguage(stay?.reservation?.preferredLanguage);
        const lang: Language = prefLang === 'de' || prefLang === 'fr' ? prefLang : 'en';
        const submitted = await submitDraft({
          sessionId: input.sessionId,
          unitId: input.unitId,
          ...(input.reservationId ? { reservationId: input.reservationId } : {}),
          language: lang,
          summary: updated.summary || summary || 'Guest support request',
          ...(updated.category ? { category: updated.category } : {})
        });
        return {
          status: 'ok',
          retryable: false,
          message: 'Submitted the guest support ticket for Arbio team action.',
          data: {
            status: submitted.draft.status,
            ticketId: submitted.guestTicket.ticketId,
            guestStatus: submitted.guestTicket.guestStatus
          }
        };
      }

      return {
        status: 'ok',
        retryable: false,
        message: 'Updated the guest case summary draft shown on screen.',
        data: {
          status: updated.status,
          summary: updated.summary,
          factCount: updated.facts.length,
          attemptedStepsCount: updated.attemptedSteps.length
        }
      };
    }

    if (name === 'search_public_web') {
      const rawQuery = typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!rawQuery) {
        return {
          status: 'error',
          retryable: false,
          message: 'Public web search query cannot be empty.'
        };
      }

      type ConciergeCategory = 'weather' | 'places' | 'events' | 'transit' | 'practical' | 'general';
      const rawCat = typeof args['category'] === 'string' ? args['category'].trim() : undefined;
      const validCats = new Set<ConciergeCategory>(['weather', 'places', 'events', 'transit', 'practical', 'general']);
      const inferCategory = (q: string): ConciergeCategory => {
        const l = q.toLowerCase();
        if (/\b(weather|wetter|météo|meteo|temperature|temperatur|température|rain|regen|pluie|snow|schnee|sunny|forecast|vorhersage|umbrella|coat|degrees|grad)\b/i.test(l)) {
          return 'weather';
        }
        if (/\b(event|events|christmas\s*market|weihnachtsmarkt|concert|konzert|exhibition|ausstellung|festival|flea\s*market|flohmarkt|tonight|weekend|heute\s*abend|wochenende)\b/i.test(l)) {
          return 'events';
        }
        if (/\b(train|tram|u-?bahn|s-?bahn|bus|subway|metro|airport|flughafen|aéroport|station|bahnhof|hbf|hauptbahnhof|westbahnhof|bvg|wiener\s*linien|fex|cat|strike|streik|transit|transport)\b/i.test(l)) {
          return 'transit';
        }
        if (/\b(pharmacy|apotheke|pharmacie|notdienst|supermarket|supermarkt|grocery|groceries|späti|spaeti|doctor|arzt|hospital|luggage|gepäck|locker|schließfach|atm|laundromat)\b/i.test(l)) {
          return 'practical';
        }
        if (/\b(cafe|café|coffee|kaffee|bakery|bäckerei|restaurant|food|eat|dinner|lunch|breakfast|frühstück|brunch|bar|park|playground|spielplatz|museum|gallery|walk|things\s*to\s*do|activities|nearby|recommend)\b/i.test(l)) {
          return 'places';
        }
        return 'general';
      };
      const category: ConciergeCategory =
        rawCat && validCats.has(rawCat as ConciergeCategory) ? (rawCat as ConciergeCategory) : inferCategory(rawQuery);

      // Resolve strictly public neighborhood & non-PII stay context from 4-layer arbio_data
      const lookupUnitId = input.unitId === 'kastanienhof-3b' ? 'unt-a80ad179fd0b' : input.unitId;
      const hierarchy = arbioOps.resolveUnitHierarchy(lookupUnitId);
      const guestCtx = arbioOps.getUnitContext(lookupUnitId, 'guest', rawQuery);
      const guestStay = getUnitScopedStay(lookupUnitId, input.reservationId);
      const staffStay = arbioOps.getStayStatus(
        {
          unitId: lookupUnitId,
          ...(input.reservationId ? { reservationId: input.reservationId } : {})
        },
        'staff'
      );

      const city = hierarchy?.city.city ?? guestCtx?.city ?? 'Berlin';
      const countryCode = hierarchy?.city.country ?? guestCtx?.country ?? 'DE';
      const tavilyCountry = countryCode === 'AT' ? 'austria' : 'germany';
      const zipCode = hierarchy?.property.profile.address.zipCode ?? (city === 'Wien' ? '1050' : '10437');
      const headline = hierarchy?.property.profile.headline ?? '';
      let neighborhood = '';
      if (/prenzlauer\s*berg/i.test(headline) || zipCode === '10437') neighborhood = 'Prenzlauer Berg';
      else if (/neukölln|neukoelln/i.test(headline) || zipCode === '12047') neighborhood = 'Neukölln';
      else if (/margareten/i.test(headline) || zipCode === '1050') neighborhood = 'Margareten';
      else if (/westbahnhof|15th/i.test(headline) || zipCode === '1150') neighborhood = 'Westbahnhof';
      else if (hierarchy?.property.profile.address.street) neighborhood = hierarchy.property.profile.address.street;

      const comp = staffStay?.reservation?.guest.composition;
      const hasChildren = Boolean(comp && (comp.children > 0 || comp.infants > 0));
      const hasPets = Boolean((comp?.pets ?? guestStay?.reservation?.pets ?? 0) > 0);
      const purposeOfTravel = staffStay?.reservation?.guest.trip?.purposeOfTravel ?? null;

      // Scrub any accidental private tokens from rawQuery before building the public web query
      const scrubbedQuery = rawQuery
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '')
        .replace(/\b(?:rsv|unt|slc|sml|bld|prp)-[a-z0-9_-]+\b/gi, '')
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/\b(?:password|passphrase|passwd|pwd|api[- ]?key|access[- ]?token|secret)\b/gi, '')
        .replace(/\b(?:booking|reservation|confirmation)\s+(?:id|code|number|reference)\b/gi, '')
        .replace(/\b\d{9,}\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!scrubbedQuery) {
        return {
          status: 'error',
          retryable: false,
          message: 'Query contained only private or invalid tokens; ask with a public topic.'
        };
      }

      const lowerScrubbed = scrubbedQuery.toLowerCase();
      const mentionsLocation =
        lowerScrubbed.includes(city.toLowerCase()) ||
        (city.toLowerCase() === 'wien' && lowerScrubbed.includes('vienna')) ||
        (neighborhood && lowerScrubbed.includes(neighborhood.toLowerCase())) ||
        lowerScrubbed.includes(zipCode);

      const locationLabel = [neighborhood, zipCode, city].filter(Boolean).join(' ');
      let contextualQuery = scrubbedQuery;
      if (!mentionsLocation) {
        if (category === 'weather') {
          contextualQuery = `${scrubbedQuery} in ${locationLabel} today`;
        } else if (category === 'events') {
          contextualQuery = `${scrubbedQuery} in ${neighborhood ? `${neighborhood} ${city}` : city}`;
        } else {
          const groupHint =
            category === 'places' && hasChildren && !/kid|child|family/i.test(scrubbedQuery)
              ? 'family friendly'
              : category === 'places' && hasPets && /\b(park|walk|cafe|café|outdoor)\b/i.test(scrubbedQuery) && !/dog|pet/i.test(scrubbedQuery)
                ? 'dog friendly'
                : '';
          contextualQuery = [scrubbedQuery, groupHint, `near ${locationLabel}`].filter(Boolean).join(' ');
        }
      }
      contextualQuery = contextualQuery.slice(0, 300).trim();

      const localTips = (guestCtx?.nearby ?? []).map((n) => `${n.title} (${n.type}): ${n.description}`);
      const stayContextHints: string[] = [
        `Apartment area: ${[neighborhood, zipCode, city].filter(Boolean).join(', ')}`,
        ...(guestCtx?.cityNotes ? [`Local note: ${guestCtx.cityNotes.replace(/\s+/g, ' ').trim()}`] : []),
        ...(hasChildren ? ['Guest group includes children/infants — highlight family-friendly options when relevant.'] : []),
        ...(hasPets ? ['Guest stay includes a pet — note pet-friendly options when relevant.'] : []),
        ...(purposeOfTravel ? [`Trip purpose: ${purposeOfTravel}`] : []),
        ...(guestStay?.reservation?.checkOutTime ? [`Check-out time: ${guestStay.reservation.checkOutTime}`] : [])
      ];

      if (!options.providerConfig?.tavilyApiKey) {
        return {
          status: 'not_found',
          retryable: false,
          message: 'Public web search is not configured in this environment; do not guess local business hours or details.',
          sources: []
        };
      }

      const tavilyOpts: PublicWebSearchOptions = {
        searchDepth: 'fast',
        chunksPerSource: 3,
        maxResults: 5,
        country: tavilyCountry,
        timeoutMs: 3_200,
        useCache: true,
        ...(category === 'weather' ? { timeRange: 'day' as const } : {}),
        ...(category === 'events' ? { timeRange: 'week' as const } : {})
      };

      const searchStartedMs = Date.now();
      const searchStepId = `trc_tvly_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
      emitTraceStep({
        id: searchStepId,
        sessionId: input.sessionId,
        stage: 'voice-tool',
        nodeName: `Tavily Fast Search (${category})`,
        status: 'running',
        startedAt: new Date(searchStartedMs).toISOString(),
        live: true,
        provider: 'tavily-fast-search',
        summary: clampShort(`Searching "${contextualQuery}" (${tavilyCountry})…`, 220),
        input: {
          rawQuery,
          contextualQuery,
          category,
          searchDepth: 'fast',
          country: tavilyCountry,
          ...(tavilyOpts.timeRange ? { timeRange: tavilyOpts.timeRange } : {})
        }
      });

      try {
        const results = await tavilySearch(
          { apiKey: options.providerConfig.tavilyApiKey },
          contextualQuery,
          tavilyOpts
        );
        const completedMs = Date.now();

        emitTraceStep({
          id: searchStepId,
          sessionId: input.sessionId,
          stage: 'voice-tool',
          nodeName: `Tavily Fast Search (${category})`,
          status: results.length > 0 ? 'ok' : 'warning',
          startedAt: new Date(searchStartedMs).toISOString(),
          completedAt: new Date(completedMs).toISOString(),
          durationMs: Math.max(0, completedMs - searchStartedMs),
          live: true,
          provider: 'tavily-fast-search',
          summary: clampShort(
            `Tavily fast (${category}) → ${results.length} live source(s) near ${neighborhood || city} in ${Math.max(0, completedMs - searchStartedMs)}ms`,
            240
          ),
          input: { contextualQuery, category, country: tavilyCountry },
          output: {
            resultCount: results.length,
            topTitles: results.slice(0, 3).map((r) => r.title),
            curatedNearbyCount: localTips.length
          }
        });

        const cardCategory: ScreenCardCategory =
          category === 'general' ? 'places' : category;
        const cardTitlePrefix: Record<ConciergeCategory, string> = {
          weather: `Weather · ${neighborhood || city}`,
          places: `Nearby Picks · ${neighborhood || city}`,
          events: `What's On · ${neighborhood || city}`,
          transit: `Transit · ${neighborhood || city}`,
          practical: `Local Info · ${neighborhood || city}`,
          general: `Local Lookup · ${neighborhood || city}`
        };

        const cards: ScreenCard[] = [];
        if (results.length > 0) {
          const primary = results[0]!;
          const topItems = results
            .slice(0, 3)
            .map((r) => clampShort(`${r.title}: ${r.excerpt}`, 200));
          if (localTips.length > 0 && (category === 'places' || category === 'transit' || category === 'practical')) {
            topItems.push(clampShort(`House tip — ${localTips[0]!}`, 200));
          }
          cards.push({
            id: `card-concierge-${category}`,
            kind: 'source',
            category: cardCategory,
            title: clampShort(cardTitlePrefix[category], 110),
            body: clampShort(primary.excerpt, 320),
            items: topItems.slice(0, 4),
            sourceIds: results.slice(0, 3).map((r) => r.id),
            ...(primary.url ? { url: primary.url } : {})
          });
        }

        return {
          status: results.length > 0 || localTips.length > 0 ? 'ok' : 'not_found',
          retryable: false,
          message:
            results.length > 0
              ? 'Live neighborhood web results and house context retrieved. Answer concisely and note that details are on the guest screen.'
              : 'No live web matches found; use only the curated apartment tips if applicable.',
          data: {
            location: locationLabel,
            category,
            contextualQueryUsed: contextualQuery,
            ...(localTips.length > 0 ? { curatedNearby: localTips.slice(0, 5) } : {}),
            stayContextHints,
            topResults: results.slice(0, 4).map((r) => ({
              title: r.title,
              excerpt: clampShort(r.excerpt, 280),
              ...(r.url ? { url: r.url } : {}),
              ...(r.publishedAt ? { publishedAt: r.publishedAt } : {})
            }))
          },
          sources: results,
          ...(cards.length > 0 ? { cards } : {})
        };
      } catch {
        const failedMs = Date.now();
        emitTraceStep({
          id: searchStepId,
          sessionId: input.sessionId,
          stage: 'voice-tool',
          nodeName: `Tavily Fast Search (${category})`,
          status: 'error',
          startedAt: new Date(searchStartedMs).toISOString(),
          completedAt: new Date(failedMs).toISOString(),
          durationMs: Math.max(0, failedMs - searchStartedMs),
          live: true,
          provider: 'tavily-fast-search',
          summary: 'Tavily fast search failed; serving curated local fallback if available',
          input: { contextualQuery, category },
          output: { error: 'web_search_unavailable', curatedFallbackCount: localTips.length }
        });
        if (localTips.length > 0) {
          return {
            status: 'ok',
            retryable: false,
            message: 'Live web search is temporarily unavailable; answer strictly from curated apartment nearby notes.',
            data: {
              location: locationLabel,
              curatedNearby: localTips.slice(0, 5),
              stayContextHints
            },
            sources: []
          };
        }
        return {
          status: 'error',
          retryable: false,
          message: 'Public web search is temporarily unavailable; do not guess local details.',
          sources: []
        };
      }
    }

    if (name === 'inspect_public_page') {
      const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
      const rawFocus = typeof args['focus'] === 'string' ? args['focus'].trim() : undefined;
      const safeUrl = safePublicHttpUrl(rawUrl);
      if (!safeUrl) {
        return {
          status: 'error',
          retryable: false,
          message: 'Please provide a valid public http(s) URL to inspect.'
        };
      }
      if (!options.providerConfig?.tavilyApiKey) {
        return {
          status: 'not_found',
          retryable: false,
          message: 'Page inspection is not configured in this environment; do not guess page contents.',
          sources: []
        };
      }

      const scrubbedFocus = rawFocus
        ? rawFocus
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '')
            .replace(/https?:\/\/\S+/gi, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 220)
        : undefined;

      const startedMs = Date.now();
      const extractStepId = `trc_ext_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
      emitTraceStep({
        id: extractStepId,
        sessionId: input.sessionId,
        stage: 'voice-tool',
        nodeName: 'Tavily Page Extract',
        status: 'running',
        startedAt: new Date(startedMs).toISOString(),
        live: true,
        provider: 'tavily-extract',
        summary: clampShort(`Extracting live details from ${safeUrl}…`, 220),
        input: { url: safeUrl, ...(scrubbedFocus ? { focus: scrubbedFocus } : {}) }
      });

      try {
        const extracted = await tavilyExtract(
          { apiKey: options.providerConfig.tavilyApiKey },
          safeUrl,
          {
            ...(scrubbedFocus ? { focusQuery: scrubbedFocus } : {}),
            chunksPerSource: 3,
            timeoutMs: 3_400,
            useCache: true
          }
        );
        const completedMs = Date.now();
        emitTraceStep({
          id: extractStepId,
          sessionId: input.sessionId,
          stage: 'voice-tool',
          nodeName: 'Tavily Page Extract',
          status: extracted.length > 0 ? 'ok' : 'warning',
          startedAt: new Date(startedMs).toISOString(),
          completedAt: new Date(completedMs).toISOString(),
          durationMs: Math.max(0, completedMs - startedMs),
          live: true,
          provider: 'tavily-extract',
          summary: clampShort(
            `Tavily extract → ${extracted.length} excerpt(s) in ${Math.max(0, completedMs - startedMs)}ms`,
            220
          ),
          input: { url: safeUrl, ...(scrubbedFocus ? { focus: scrubbedFocus } : {}) },
          output: { excerptCount: extracted.length }
        });

        const primary = extracted[0];
        const cards: ScreenCard[] = primary
          ? [
              {
                id: `card-extract-${createHash('sha256').update(safeUrl).digest('hex').slice(0, 12)}`,
                kind: 'source',
                category: 'places',
                title: clampShort(primary.title, 110),
                body: clampShort(primary.excerpt, 360),
                sourceIds: [primary.id],
                url: safeUrl
              }
            ]
          : [];

        return {
          status: extracted.length > 0 ? 'ok' : 'not_found',
          retryable: false,
          message:
            extracted.length > 0
              ? 'Extracted live page content.'
              : 'Could not extract readable text from that page.',
          sources: extracted,
          ...(cards.length > 0 ? { cards } : {})
        };
      } catch {
        const failedMs = Date.now();
        emitTraceStep({
          id: extractStepId,
          sessionId: input.sessionId,
          stage: 'voice-tool',
          nodeName: 'Tavily Page Extract',
          status: 'error',
          startedAt: new Date(startedMs).toISOString(),
          completedAt: new Date(failedMs).toISOString(),
          durationMs: Math.max(0, failedMs - startedMs),
          live: true,
          provider: 'tavily-extract',
          summary: 'Tavily page extraction failed',
          input: { url: safeUrl },
          output: { error: 'extract_failed' }
        });
        return {
          status: 'error',
          retryable: false,
          message: 'Could not read that web page right now; do not guess its contents.',
          sources: []
        };
      }
    }

    if (name === 'pin_guest_card') {
      const rawTitle = typeof args['title'] === 'string' ? args['title'].trim() : '';
      const rawBody = typeof args['body'] === 'string' ? args['body'].trim() : '';
      if (!rawTitle || !rawBody) {
        return {
          status: 'error',
          retryable: false,
          message: 'Both title and body are required to pin a guest card.'
        };
      }
      const rawCat = typeof args['category'] === 'string' ? args['category'].trim() : undefined;
      const validCardCats = new Set<ScreenCardCategory>([
        'weather',
        'places',
        'events',
        'transit',
        'practical',
        'itinerary',
        'action',
        'house'
      ]);
      const category: ScreenCardCategory =
        rawCat && validCardCats.has(rawCat as ScreenCardCategory)
          ? (rawCat as ScreenCardCategory)
          : 'itinerary';
      const rawItems = Array.isArray(args['items'])
        ? args['items'].filter((x): x is string => typeof x === 'string')
        : [];
      const cleanItems = rawItems
        .map((item) => clampShort(sanitizeGuestFacingText(item, ''), 200))
        .filter((item) => item.length > 0)
        .slice(0, 6);
      const safeUrl = typeof args['url'] === 'string' ? safePublicHttpUrl(args['url'].trim()) : undefined;
      const safeTitle = clampShort(sanitizeGuestFacingText(rawTitle, 'Companion Plan'), 110);
      const safeBody = clampShort(sanitizeGuestFacingText(rawBody, ''), 420);
      const cardSlug = safeTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'plan';

      const card: ScreenCard = {
        id: `card-pin-${category}-${cardSlug}`,
        kind: category === 'itinerary' || category === 'action' || category === 'transit' ? 'instruction' : 'source',
        category,
        title: safeTitle,
        body: safeBody || safeTitle,
        sourceIds: [],
        ...(cleanItems.length > 0 ? { items: cleanItems } : {}),
        ...(safeUrl ? { url: safeUrl } : {})
      };

      return {
        status: 'ok',
        retryable: false,
        message: 'Pinned the companion card onto the guest screen.',
        data: {
          cardId: card.id,
          title: card.title,
          itemCount: cleanItems.length
        },
        cards: [card]
      };
    }

    if (name === 'request_stay_action') {
      type StayActionType =
        | 'late_checkout'
        | 'early_checkin'
        | 'stay_extension'
        | 'extra_supplies'
        | 'extra_cleaning'
        | 'book_parking'
        | 'appliance_help'
        | 'other_request';
      const rawAction = typeof args['actionType'] === 'string' ? args['actionType'].trim() : '';
      const details = typeof args['details'] === 'string' ? args['details'].trim() : '';
      const preferredTime =
        typeof args['preferredTime'] === 'string' && args['preferredTime'].trim().length > 0
          ? args['preferredTime'].trim()
          : undefined;
      const submitNow = args['submitNow'] !== false;

      if (!rawAction || !details) {
        return {
          status: 'error',
          retryable: false,
          message: 'actionType and details are required to handle a stay action.'
        };
      }

      const actionType = rawAction as StayActionType;
      const lookupUnitId = input.unitId === 'kastanienhof-3b' ? 'unt-a80ad179fd0b' : input.unitId;
      const stay = getUnitScopedStay(lookupUnitId, input.reservationId);
      const guestCtx = arbioOps.getUnitContext(lookupUnitId, 'guest');
      const occupancy = arbioOps.getBuildingOccupancy(lookupUnitId);

      const categoryByAction: Record<StayActionType, CaseCategory> = {
        late_checkout: 'booking',
        early_checkin: 'booking',
        stay_extension: 'booking',
        extra_supplies: 'supplies',
        extra_cleaning: 'cleanliness',
        book_parking: 'booking',
        appliance_help: 'appliance',
        other_request: 'other'
      };
      const labelByAction: Record<StayActionType, string> = {
        late_checkout: 'Late Check-Out Request',
        early_checkin: 'Early Check-In Request',
        stay_extension: 'Stay Extension Request',
        extra_supplies: 'Extra Supplies / Item Request',
        extra_cleaning: 'Extra Housekeeping Request',
        book_parking: 'Parking Space Request',
        appliance_help: 'Appliance Assistance Request',
        other_request: 'Guest Stay Request'
      };

      const mappedCategory = categoryByAction[actionType] ?? 'other';
      const actionLabel = labelByAction[actionType] ?? 'Guest Stay Request';
      let feasibility = 'Logged for Arbio team confirmation.';
      const checkOutTime = stay?.reservation?.checkOutTime ?? guestCtx?.checkOutTime ?? '11:00';
      const sameDayTurnover = Boolean(stay?.nextArrival?.sameDayTurnover);

      if (actionType === 'late_checkout') {
        feasibility = sameDayTurnover
          ? `Standard check-out is ${checkOutTime}. Another reservation checks in on the same day, so late check-out inside the apartment is likely constrained by turnover cleaning; Central Ops will review and station luggage lockers are available nearby.`
          : `Standard check-out is ${checkOutTime}. No same-day incoming turnover is currently scheduled right after your stay; sent to Central Ops for final approval.`;
      } else if (actionType === 'early_checkin') {
        const hasPendingCleaning = Boolean(
          stay?.openJobs.some((j) => j.department.toLowerCase() === 'housekeeping')
        );
        feasibility = hasPendingCleaning
          ? 'Housekeeping preparation is scheduled before standard check-in; request routed to Central Ops & Housekeeping to check early readiness.'
          : 'Sent to Central Ops to confirm early check-in access code activation.';
      } else if (actionType === 'stay_extension') {
        if (sameDayTurnover) {
          const altCount = occupancy?.freeSameBuildingUnits.length ?? 0;
          feasibility =
            altCount > 0
              ? `Current flat has an incoming booking on your departure date, but ${altCount} other apartment(s) in the building look free — Central Ops can offer an extension move.`
              : 'Current flat has a back-to-back arrival on your departure date; Central Ops will check nearby portfolio availability.';
        } else {
          feasibility = 'Calendar immediately following your departure shows no same-day arrival conflict; Central Ops will confirm extension pricing and dates.';
        }
      } else if (actionType === 'book_parking') {
        feasibility = guestCtx?.facilities.parking
          ? `Parking info: ${clampShort(guestCtx.facilities.parking, 220)}. Sent to Central Ops / Property Management.`
          : 'No dedicated on-site parking is listed for this apartment; team will confirm nearby street/garage options.';
      } else if (actionType === 'extra_supplies') {
        feasibility = 'Routed to Housekeeping / Local Ops to arrange delivery or drop-off.';
      } else if (actionType === 'extra_cleaning') {
        feasibility = 'Routed to Housekeeping to schedule an extra cleaning window with your confirmation.';
      }

      const safeDetails = clampShort(sanitizeGuestFacingText(details, actionLabel), 380);
      const summaryLine = preferredTime
        ? `${actionLabel} (${preferredTime}): ${safeDetails}`
        : `${actionLabel}: ${safeDetails}`;

      const actionFacts: Array<{ key: string; value: string; source: CaseFact['source'] }> = [
        { key: 'requestedAction', value: actionLabel, source: 'guest-said' },
        { key: 'requestDetails', value: safeDetails, source: 'guest-said' },
        ...(preferredTime ? [{ key: 'preferredTime', value: preferredTime, source: 'guest-said' as const }] : []),
        { key: 'feasibilityNote', value: clampShort(feasibility, 320), source: 'house-guide' }
      ];

      if (!submitNow) {
        const draft = updateDraft({
          sessionId: input.sessionId,
          unitId: input.unitId,
          reservationId: input.reservationId,
          category: mappedCategory,
          summary: summaryLine,
          facts: actionFacts,
          readyToSubmit: true
        });
        const draftCard: ScreenCard = {
          id: `card-action-${actionType}`,
          kind: 'instruction',
          category: 'action',
          title: actionLabel,
          body: feasibility,
          items: [
            `Request: ${safeDetails}`,
            ...(preferredTime ? [`Preferred time: ${preferredTime}`] : []),
            'Status: Ready on your screen to review & submit'
          ],
          sourceIds: []
        };
        return {
          status: 'ok',
          retryable: false,
          message: 'Prepared the stay action draft and checked feasibility.',
          data: {
            actionType,
            feasibility,
            draftStatus: draft.status
          },
          cards: [draftCard]
        };
      }

      const prefLang = normalizeCaseLanguage(stay?.reservation?.preferredLanguage);
      const lang: Language = prefLang === 'de' || prefLang === 'fr' ? prefLang : 'en';
      const submitted = await submitDraft({
        sessionId: input.sessionId,
        unitId: input.unitId,
        ...(input.reservationId ? { reservationId: input.reservationId } : {}),
        language: lang,
        transcript: [{ speaker: 'guest', text: summaryLine }],
        summary: summaryLine,
        category: mappedCategory,
        facts: actionFacts,
        idempotencyKey: `stay-action-${input.sessionId}-${actionType}-${createHash('sha256').update(summaryLine).digest('hex').slice(0, 10)}`
      });

      const submittedCard: ScreenCard = {
        id: `card-action-${actionType}`,
        kind: 'notification',
        category: 'action',
        title: `${actionLabel} · Sent`,
        body: feasibility,
        items: [
          `Ticket: ${submitted.guestTicket.ticketId}`,
          `Request: ${safeDetails}`,
          ...(preferredTime ? [`Requested window: ${preferredTime}`] : []),
          `Status: ${submitted.guestTicket.guestStatus}`
        ],
        sourceIds: []
      };

      return {
        status: 'ok',
        retryable: false,
        message: 'Checked apartment feasibility and submitted the stay request to the Arbio team.',
        data: {
          actionType,
          submitted: true,
          ticketId: submitted.guestTicket.ticketId,
          guestStatus: submitted.guestTicket.guestStatus,
          feasibility,
          sameDayTurnover
        },
        cards: [submittedCard]
      };
    }

    return {
      status: 'error',
      retryable: false,
      message: 'Requested tool is not available.'
    };
  }

  async function triggerProactiveOrSituation(
    input: TriggerProactiveOrSituationInput
  ): Promise<TriggerProactiveOrSituationResult> {
    const signals = arbioOps.scanProactiveSignals();
    const signal = input.signalId ? signals.find((s) => s.id === input.signalId) : undefined;
    if (input.signalId && !signal) {
      throw new TicketError(`Proactive signal not found: ${input.signalId}`, {
        code: 'PROACTIVE_SIGNAL_NOT_FOUND',
        httpStatus: 404
      });
    }

    const effectiveSituationId = input.situationId ?? signal?.situationId;
    const situation = effectiveSituationId ? arbioOps.getSituation(effectiveSituationId) ?? undefined : undefined;
    if (input.situationId && !situation) {
      throw new TicketError(`Situation not found: ${input.situationId}`, {
        code: 'SITUATION_NOT_FOUND',
        httpStatus: 404
      });
    }

    if (!signal && !situation) {
      throw new TicketError('Either signalId or situationId must be provided.', {
        code: 'INVALID_TRIGGER_REQUEST',
        httpStatus: 400
      });
    }

    const unitId = signal?.unitId ?? situation?.refs.unitResourceIds?.[0];
    if (!unitId) {
      throw new TicketError('Unable to determine unitId for proactive/situation trigger.', {
        code: 'INVALID_TRIGGER_REQUEST',
        httpStatus: 400
      });
    }
    const reservationId = signal?.reservationId ?? situation?.refs.reservationResourceIds?.[0];

    const transcript: TranscriptTurn[] = [];
    const facts: CaseFact[] = [];
    const extraStaffNotes: string[] = [];
    const extraEvidenceRefs: string[] = [];

    if (signal) {
      transcript.push({
        speaker: 'staff',
        text: `[Proactive anomaly ${signal.kind} / ${signal.severity}] ${signal.title}. ${signal.summary}`,
        timestamp: signal.detectedAt
      });
      facts.push(
        { key: 'signalKind', value: signal.kind, source: 'staff' },
        { key: 'suggestedTeam', value: signal.suggestedTeam, source: 'staff' }
      );
      extraStaffNotes.push(`Proactive scan signal ${signal.id}: ${signal.summary}`);
      extraEvidenceRefs.push(...signal.evidenceIds);
    }

    if (situation) {
      transcript.push({
        speaker: signal ? 'system' : 'guest',
        text: `${situation.title}. ${situation.whatIsGoingOn}`,
        timestamp: arbioOps.getSnapshotTime()
      });
      facts.push({ key: 'situationId', value: situation.id, source: 'staff' });
      extraEvidenceRefs.push(`situation:${situation.id}`);
    }

    const issueText = transcript.map((t) => t.text).join('\n');
    const runId = randomUUID().replace(/-/g, '').slice(0, 12);
    const ctxStepId = `trc_ctx_${runId}`;
    const enriched = buildTracedTriageContext(input.sessionId, ctxStepId, {
      unitId,
      reservationId,
      issueText,
      situationId: situation?.id,
      extraStaffNotes,
      extraEvidenceRefs
    });

    const stay = arbioOps.getStayStatus(
      { unitId: enriched.effectiveUnitId, ...(enriched.effectiveReservationId ? { reservationId: enriched.effectiveReservationId } : {}) },
      'guest',
      enriched.asOfIso
    );
    const language = normalizeCaseLanguage(stay?.reservation?.preferredLanguage);

    const idempotencyKey =
      input.idempotencyKey ??
      `proactive-${signal?.id ?? ''}-${situation?.id ?? ''}-${enriched.effectiveUnitId}`.slice(0, 120);

    const { ingested } = await runTracedTriageAndIntake(input.sessionId, ctxStepId, runId, {
      idempotencyKey,
      unitId: enriched.effectiveUnitId,
      ...(enriched.effectiveReservationId ? { reservationId: enriched.effectiveReservationId } : {}),
      city: enriched.city,
      language,
      channel: signal ? 'staff' : 'platform-message',
      reporter: signal ? 'staff' : 'guest',
      transcript,
      facts,
      localTimeIso: enriched.asOfIso,
      context: enriched.context
    });
    return {
      ticket: ingested.ticket,
      case: ingested.case,
      created: ingested.created,
      deduplicated: ingested.deduplicated,
      correlated: ingested.correlated,
      ...(signal ? { signal } : {}),
      ...(situation ? { situation } : {})
    };
  }

  function replayTicketSituationEvent(
    ticketId: string,
    replayOpts: { situationId?: string; eventIndex?: number; customText?: string; actor?: string } = {}
  ): ReplayTicketEventResult {
    const ticket = tickets.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const effectiveSituationId = replayOpts.situationId ?? ticket.situationId;
    const situation = effectiveSituationId
      ? arbioOps.getSituation(effectiveSituationId)
      : matchSituationForUnit(arbioOps, ticket.unitId, ticket.reservationId, ticket.title);

    if (replayOpts.customText && replayOpts.customText.trim().length > 0) {
      const res = tickets.replaySituationEvent(ticketId, replayOpts.customText.trim(), {
        actor: replayOpts.actor ?? 'staff:replay'
      });
      const total = situation?.whatCanStillHappen.length ?? 0;
      const replayedCount = res.ticket.replayedEventCount ?? 1;
      return {
        ticket: res.ticket,
        replayedEvent: res.event,
        remainingEvents: Math.max(0, total - replayedCount)
      };
    }

    if (!situation || situation.whatCanStillHappen.length === 0) {
      return { ticket, replayedEvent: null, remainingEvents: 0 };
    }

    const idx = replayOpts.eventIndex ?? (ticket.replayedEventCount ?? 0);
    const nextEvent = situation.whatCanStillHappen[idx];
    if (!nextEvent) {
      return { ticket, replayedEvent: null, remainingEvents: 0 };
    }

    const res = tickets.replaySituationEvent(ticketId, nextEvent, {
      actor: replayOpts.actor ?? nextEvent.by ?? 'staff:replay',
      at: nextEvent.at
    });

    const remainingEvents = Math.max(
      0,
      situation.whatCanStillHappen.length - (res.ticket.replayedEventCount ?? idx + 1)
    );

    return {
      ticket: res.ticket,
      replayedEvent: res.event,
      remainingEvents
    };
  }

  function listUnitsCatalog(): UnitSummary[] {
    const units = arbioOps.listUnitsSummary();
    const hasLegacyAliasTopLevel = units.some((u) => u.unitId === 'kastanienhof-3b');
    if (hasLegacyAliasTopLevel) return units;
    const loft31 = units.find((u) => u.unitId === 'unt-a80ad179fd0b');
    return [
      ...units,
      {
        unitId: 'kastanienhof-3b',
        idReference: 'DEMO-3B',
        name: 'Kastanienhof 3B (Demo Alias)',
        city: loft31?.city ?? 'Berlin',
        buildingId: loft31?.buildingId ?? 'bld-lindenhof-hh',
        buildingName: loft31?.buildingName ?? 'Lindenhof Hinterhaus',
        propertyId: loft31?.propertyId ?? 'prp-0efd576848a5',
        propertyName: 'Kastanienhof (Demo)',
        maxOccupancy: loft31?.maxOccupancy ?? 4,
        maxPetsAllowed: loft31?.maxPetsAllowed ?? 0,
        activeReservationId: loft31?.activeReservationId ?? null,
        activeGuestFirstName: loft31?.activeGuestFirstName ?? null,
        situationIds: loft31?.situationIds ?? [],
        aliases: ['unt-a80ad179fd0b']
      }
    ];
  }

  const guestSpeechBuffers = new Map<string, string[]>();
  const autoTriageTimers = new Map<string, NodeJS.Timeout>();
  const autoTriageInFlight = new Set<string>();
  const lastAutoTriagedLength = new Map<string, number>();
  const autoTriageEnabled = options.autoTriageEnabled ?? !isTestEnv;
  const autoTriageDebounceMs = options.autoTriageDebounceMs ?? 2_500;

  function scheduleAutoTriage(params: {
    sessionId: string;
    unitId: string;
    reservationId?: string;
    language: Language;
  }): void {
    if (!autoTriageEnabled) return;
    const prevTimer = autoTriageTimers.get(params.sessionId);
    if (prevTimer) clearTimeout(prevTimer);

    const timer = setTimeout(() => {
      autoTriageTimers.delete(params.sessionId);
      if (autoTriageInFlight.has(params.sessionId)) return;

      const buf = guestSpeechBuffers.get(params.sessionId);
      if (!buf || buf.length === 0) return;
      const combined = buf.join(' ').trim();
      const prevLen = lastAutoTriagedLength.get(params.sessionId) ?? 0;
      if (combined.length <= prevLen) return;

      autoTriageInFlight.add(params.sessionId);
      lastAutoTriagedLength.set(params.sessionId, combined.length);
      const existingDraft = drafts.get(params.sessionId);
      const turns: TranscriptTurn[] = [{ speaker: 'guest', text: combined }];

      void submitDraft({
        sessionId: params.sessionId,
        unitId: params.unitId,
        ...(params.reservationId ? { reservationId: params.reservationId } : {}),
        language: params.language,
        transcript: turns,
        summary: existingDraft?.summary || clampShort(combined.slice(-360), 360),
        ...(existingDraft?.category ? { category: existingDraft.category } : {}),
        mergeExtractedFacts: true
      })
        .catch(() => {
          warn('Background auto-triage run failed.');
        })
        .finally(() => {
          autoTriageInFlight.delete(params.sessionId);
        });
    }, autoTriageDebounceMs);
    timer.unref?.();
    autoTriageTimers.set(params.sessionId, timer);
  }

  function dispose(): void {
    for (const timer of autoTriageTimers.values()) {
      clearTimeout(timer);
    }
    autoTriageTimers.clear();
  }

  function searchGuestHouseExcerpts(unitId: string, query: string): SourceReference[] {
    if (unitId === 'kastanienhof-3b' || unitId === 'demo-unit-01') return [];
    const guestCtx = arbioOps.getUnitContext(unitId, 'guest', query);
    if (!guestCtx) return [];

    const q = query.toLowerCase();
    const sources: SourceReference[] = [];
    const pushExcerpt = (id: string, title: string, excerpt: string): void => {
      const cleaned = clampShort(excerpt, 500);
      if (!cleaned || sources.length >= 3 || sources.some((s) => s.id === id)) return;
      sources.push({
        id,
        title: clampShort(title, 120),
        unitId,
        version: 'arbio-ops-guest-v1',
        excerpt: cleaned,
        kind: 'house',
        maySpeak: true,
        mayDisplay: true
      });
    };

    if (/\b(wi-?fi|wlan|internet|router|password|passwort|network)\b/i.test(q) && guestCtx.wifi) {
      pushExcerpt(
        `${unitId}-wifi`,
        `${guestCtx.unitName} Wi-Fi`,
        `Network: ${guestCtx.wifi.ssid ?? 'see router'}. Password: ${guestCtx.wifi.password ?? 'see unit card'}. ${guestCtx.wifi.routerLocation ?? ''} ${guestCtx.wifi.instructions ?? ''}`
      );
    }
    if (/\b(heat|heating|heizung|boiler|therme|hot\s*water|warmwasser|radiator|cold|kalt|f\.?28)\b/i.test(q)) {
      const text = [guestCtx.technicalGuidance.heating, guestCtx.technicalGuidance.boiler].filter(Boolean).join(' ');
      if (text) pushExcerpt(`${unitId}-heating`, `${guestCtx.unitName} heating`, text);
    }
    if (/\b(key|keybox|lock|code|door|tür|schlüssel|check[\s-]?in|access|entry|pin)\b/i.test(q) && guestCtx.accessSteps.length > 0) {
      const text = guestCtx.accessSteps.slice(0, 3).map((s) => `${s.name}: ${s.instructions.join(' ')}`).join(' | ');
      pushExcerpt(`${unitId}-access`, `${guestCtx.unitName} access`, text);
    }
    if (/\b(pet|dog|cat|hund|katze|quiet|ruhe|rule|regel|check[\s-]?out|trash|müll)\b/i.test(q)) {
      const parts = [
        guestCtx.checkOutTime ? `Check-out: ${guestCtx.checkOutTime}.` : '',
        guestCtx.houseRules.petsPolicy ? `Pets: ${guestCtx.houseRules.petsPolicy}.` : '',
        guestCtx.houseRules.quietHours ? `Quiet hours: ${guestCtx.houseRules.quietHours}.` : ''
      ].filter(Boolean);
      if (parts.length > 0) pushExcerpt(`${unitId}-rules`, `${guestCtx.unitName} house rules`, parts.join(' '));
    }
    if (/\b(wash|dryer|shower|dusche|oven|stove|hob|dish|tv|coffee|machine|appliance)\b/i.test(q) && guestCtx.equipment.length > 0) {
      const matchedEq = guestCtx.equipment.filter((e) => q.split(/\W+/).some((tok) => tok.length > 2 && `${e.name} ${e.location ?? ''}`.toLowerCase().includes(tok)));
      const picked = (matchedEq.length > 0 ? matchedEq : guestCtx.equipment).slice(0, 3);
      pushExcerpt(
        `${unitId}-equipment`,
        `${guestCtx.unitName} equipment`,
        picked.map((e) => `${e.name}${e.location ? ` (${e.location})` : ''}${e.status ? ` [${e.status}]` : ''}`).join('; ')
      );
    }

    for (const art of guestCtx.knowledgeArticles.filter((a) => (a.relevanceScore ?? 0) > 0).slice(0, 3)) {
      pushExcerpt(art.resourceId, art.title, art.body);
    }
    return sources;
  }

  const sentIntentKinds = new Map<string, Set<string>>();
  function sendDetectedIntents(sessionId: string, utterance: string): void {
    const bridge = options.arbioBridge;
    if (!bridge) return;
    const kinds = detectIntentKinds(utterance);
    if (kinds.length === 0) return;
    let sent = sentIntentKinds.get(sessionId);
    if (!sent) {
      if (sentIntentKinds.size >= MAX_DRAFTS_IN_MEMORY) {
        const oldest = sentIntentKinds.keys().next().value;
        if (oldest) sentIntentKinds.delete(oldest);
      }
      sent = new Set();
      sentIntentKinds.set(sessionId, sent);
    }
    for (const kind of kinds) {
      if (sent.has(kind)) continue;
      sent.add(kind);
      void bridge
        .sendIntent(sessionId, kind, { details: { text: clampShort(utterance, 1000) } })
        .catch(() => warn('Arbio intake (intent) failed.'));
    }
  }

  function observeGuestSpeech(
    sessionId: string,
    unitId: string,
    reservationId: string | undefined,
    text: string,
    language: Language = 'en'
  ): void {
    const cleaned = redactCodes(text.replace(/\s+/g, ' ').trim());
    if (!cleaned) return;
    sendDetectedIntents(sessionId, cleaned);
    let buf = guestSpeechBuffers.get(sessionId);
    if (!buf) {
      if (guestSpeechBuffers.size >= MAX_DRAFTS_IN_MEMORY) {
        const oldest = guestSpeechBuffers.keys().next().value;
        if (oldest) guestSpeechBuffers.delete(oldest);
      }
      buf = [];
      guestSpeechBuffers.set(sessionId, buf);
    }
    buf.push(cleaned);
    if (buf.length > 60) buf.splice(0, buf.length - 60);

    const combined = buf.join(' ').trim();
    // Wait until we have a meaningful phrase (at least ~4 words) before updating the draft card.
    if (combined.split(/\s+/).length < 4) return;

    const existing = drafts.get(sessionId);
    const lower = combined.toLowerCase();
    let category: CaseCategory | undefined = existing?.category;
    if (/\b(gas\s*smell|smoke|fire|alarm|smoke\s*detector|rauchmelder|injured|emergency|might\s*die|danger)\b/i.test(lower)) category = 'safety';
    else if (/\b(heat|heating|heizung|heater|boiler|therme|radiator|hot\s*water|warmwasser|f\.?28|f\.?29|freezing|kalt|cold)\b/i.test(lower)) category = 'heating-hot-water';
    else if (/\b(shower|dusche|leak|water|wasser|drip|flood|pipe|toilet|wc|drain|sink)\b/i.test(lower)) category = 'water-leak';
    else if (/\b(lock|key|keybox|code|door|tür|schlüssel|locked\s*out|keypad|battery)\b/i.test(lower)) category = 'access';
    else if (/\b(wi-?fi|wlan|internet|router|tv|television|netflix)\b/i.test(lower)) category = 'internet-tv';
    else if (/\b(bed\s*bug|bug|pest|cockroach|insect|mouse|ant|bettwanze)\b/i.test(lower)) category = 'pests';
    else if (/\b(mould|mold|schimmel|dirty|clean|stain|towel|linen|smell)\b/i.test(lower)) category = 'cleanliness';
    else if (/\b(washer|washing\s*machine|dishwasher|oven|stove|fridge|coffee|appliance|broken|not\s*working)\b/i.test(lower)) category = 'appliance';
    else if (/\b(noise|loud|party|neighbour|neighbor|lärm)\b/i.test(lower)) category = 'noise-neighbours';
    else if (/\b(check[\s-]?out|check[\s-]?in|extend|extension|booking|pet|dog|cat)\b/i.test(lower)) category = 'booking';

    const requestsSupport = /\b(contact\s*support|send\s*someone|technician|plumber|help\s*us|fix\s*(it|this)|broken|not\s*working|doesn'?t\s*work|stopped\s*working|open\s*a?\s*ticket|report\s*(this|it)|escalate|call\s*(me|support|someone))\b/i.test(lower);

    const facts: Array<{ key: string; value: string; source: CaseFact['source'] }> = [];
    const errorCodeMatch = /\b(f\.?\d{2}|e\.?\d{2,3})\b/i.exec(combined);
    if (errorCodeMatch?.[1]) facts.push({ key: 'errorCode', value: errorCodeMatch[1].toUpperCase(), source: 'guest-said' });
    const tempMatch = /\b(\d{1,2})\s*(?:degrees?|°c|grad)\b/i.exec(combined);
    if (tempMatch?.[1]) facts.push({ key: 'temperature', value: `${tempMatch[1]}°C`, source: 'guest-said' });
    const roomMatch = /\b(bathroom|bedroom|kitchen|living\s*room|hallway|balcony|bad|schlafzimmer|küche|wohnzimmer|flur)\b/i.exec(lower);
    if (roomMatch?.[1]) facts.push({ key: 'room', value: roomMatch[1], source: 'guest-said' });
    if (/\b(toddler|baby|infant|child|kid|asthma|elderly|medical)\b/i.test(lower)) {
      facts.push({ key: 'guestNote', value: 'Guest mentioned child/vulnerable person', source: 'guest-said' });
    }
    if (/\b(shower|dusche)\b/i.test(lower)) facts.push({ key: 'fixture', value: 'shower', source: 'guest-said' });
    else if (/\b(boiler|therme|vaillant)\b/i.test(lower)) facts.push({ key: 'appliance', value: 'boiler / heating', source: 'guest-said' });
    else if (/\b(heater|radiator|heizung)\b/i.test(lower)) facts.push({ key: 'appliance', value: 'heater / radiator', source: 'guest-said' });
    else if (/\b(washing\s*machine|washer)\b/i.test(lower)) facts.push({ key: 'appliance', value: 'washing machine', source: 'guest-said' });
    if (requestsSupport) {
      facts.push({ key: 'guestRequest', value: 'Guest requested team assistance / repair', source: 'guest-said' });
    }

    const actionable = Boolean(category || facts.length > 0 || requestsSupport);
    if (!actionable) return;

    const latestSnippet = clampShort(combined.slice(-360), 360);
    updateDraft({
      sessionId,
      unitId,
      ...(reservationId ? { reservationId } : {}),
      ...(category ? { category } : {}),
      summary: latestSnippet,
      ...(facts.length > 0 ? { facts } : {})
    });

    const prevTriagedLen = lastAutoTriagedLength.get(sessionId) ?? 0;
    const isFirstAutoTriage = prevTriagedLen === 0;
    const hasSubstantialNewInfo = combined.length >= prevTriagedLen + 25;
    if (isFirstAutoTriage || hasSubstantialNewInfo) {
      scheduleAutoTriage({
        sessionId,
        unitId,
        ...(reservationId ? { reservationId } : {}),
        language
      });
    }
  }

  return {
    arbioOps,
    triage,
    tickets,
    playbooks,
    arbioBridge: options.arbioBridge,
    setBroadcasters(hooks) {
      if (hooks.onDraftChanged) onDraftChanged = hooks.onDraftChanged;
      if (hooks.onTicketStatusChanged) onTicketStatusChanged = hooks.onTicketStatusChanged;
      if (hooks.onTraceStep) onTraceStep = hooks.onTraceStep;
      if (hooks.onArbioTicket) onArbioTicket = hooks.onArbioTicket;
    },
    recordTraceStep,
    getSessionTrace,
    emitHumanActionTrace,
    setRepository(nextRepository) {
      repository = nextRepository;
    },
    listUnitsCatalog,
    getOrCreateDraft,
    updateDraft,
    observeGuestSpeech,
    searchGuestHouseExcerpts,
    dispose,
    addPhoto,
    submitDraft,
    getGuestTicketsForSession,
    executeVoiceTool,
    triggerProactiveOrSituation,
    replayTicketSituationEvent,
    ingestPayload
  };
}
