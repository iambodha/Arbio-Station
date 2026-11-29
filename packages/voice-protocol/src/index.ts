import { z } from 'zod';
import type { CaseDraftSnapshot, ExecutionTraceStep, GuestTicketStatusView } from './cases.js';

/** Guest and support languages. The guest app sends `it` too (docs/product/BRIEF.md, Agent D). */
export const languageSchema = z.enum(['en', 'de', 'fr', 'it']);
export type Language = z.infer<typeof languageSchema>;
export const modeSchema = z.enum(['ai', 'direct', 'translated']);
export type ConversationMode = z.infer<typeof modeSchema>;
export const roleSchema = z.enum(['guest', 'human', 'operator']);
export type Role = z.infer<typeof roleSchema>;
export type HealthState = 'unconfigured' | 'ready' | 'connecting' | 'active' | 'degraded' | 'failed';
export interface ProviderHealth { id: string; label: string; configured: boolean; state: HealthState; detail?: string; }
export interface Participant { id: string; role: Role; language: Language; joinedAt: string; muted: boolean; }
export type ScreenCardCategory = 'weather' | 'places' | 'events' | 'transit' | 'practical' | 'itinerary' | 'action' | 'house';
export interface SourceReference { id: string; title: string; page?: number; unitId: string; version: string; excerpt: string; kind: 'house' | 'history' | 'web'; maySpeak: boolean; mayDisplay: boolean; url?: string; publishedAt?: string; }
export interface ScreenCard { id: string; kind: 'instruction' | 'source' | 'notification' | 'warning'; title: string; body: string; sourceIds: string[]; simulated?: boolean; url?: string; category?: ScreenCardCategory; items?: string[]; }
export interface TranscriptItem {
  id: string; sessionId: string; participantId: string; role: Role | 'arbio-station' | 'system';
  kind: 'original' | 'assistant' | 'translation' | 'notice'; language: Language;
  text: string; timestamp: string; startMs?: number; endMs?: number;
  sourceIds: string[]; revision: number; supersedes?: string;
  delivery: 'received' | 'generated' | 'queued' | 'rendered' | 'partial' | 'interrupted' | 'unknown';
  recipient?: Role; provider: string; modeEpoch: number; final: boolean;
}
export interface CoverageGap { id: string; startedAt: string; endedAt?: string; participantId?: string; reason: string; }
export interface Guidance {
  id: string; sessionId: string; basedOnVersion: number; modeEpoch: number;
  action: 'answer' | 'clarify' | 'conflict' | 'wait'; text: string;
  sourceIds: string[]; uncertainties: string[]; createdAt: string;
  status: 'pending' | 'applied' | 'discarded'; discardReason?: string;
  screenCard?: ScreenCard;
}
export interface SessionSnapshot {
  id: string; unitId: string; reservationId?: string; createdAt: string; status: 'active' | 'ended';
  mode: ConversationMode; modeEpoch: number; version: number;
  language: Language; humanLanguage: Language; transport: 'local' | 'vonage';
  participants: Participant[]; transcript: TranscriptItem[]; cards: ScreenCard[];
  gaps: CoverageGap[]; providers: ProviderHealth[];
  /** True when voice, supervisor or transcription is not configured (the assistant says it is unavailable; nothing is simulated). Legacy name. */
  demo: boolean;
}
export interface SessionAccess { guest: string; human: string; operator: string; }
export interface SessionCreated { session: SessionSnapshot; tokens: SessionAccess; links: Record<Role, string>; }
export interface RoomCredentials { provider: 'local' | 'vonage'; applicationId?: string; sessionId?: string; token?: string; }
export const unitIdParamSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i);
/**
 * `POST /voice/api/sessions` (CONTRACTS.md §3). A guest token is REQUIRED: the voice server checks it
 * with `GET /guest/stay` on the API (401 refuses) and takes the reservation and unit from the API,
 * never from the body. `unitId` is accepted for older clients and only cross-checked.
 */
export const createSessionSchema = z.object({
  guestToken: z.string().min(16).max(4096),
  language: languageSchema.default('en'),
  humanLanguage: languageSchema.default('de'),
  transport: z.enum(['local', 'vonage']).default('local'),
  unitId: unitIdParamSchema.optional()
}).strict();
export type CreateSessionInput = z.infer<typeof createSessionSchema>;
/** `POST /voice/api/sessions/:sessionId/operator` body: the staff join grant from `POST /conversations/:id/join`. */
export const operatorGrantRequestSchema = z.object({ grant: z.string().min(20).max(4096) }).strict();
/**
 * Answer to a verified grant. `operatorToken` watches and steers (mode, end); `humanToken` is the
 * staff member's own media seat for take over (direct/translated). Both work for that session only.
 */
export interface OperatorAccess { operatorToken: string; humanToken: string; expiresAt: string; }
/** What the guest app gets back from session creation: its own token only, never staff tokens. */
export interface GuestSessionCreated { session: SessionSnapshot; tokens: { guest: string }; links: { guest: string }; verification: 'verified'; }
export const audioFrameSchema = z.object({ type: z.literal('audio'), pcm: z.string().max(100_000), sampleRate: z.union([z.literal(16000), z.literal(24000)]), sequence: z.number().int().nonnegative(), modeEpoch: z.number().int().nonnegative() }).strict();
export const clientCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('authenticate'), token: z.string().min(16).max(256) }).strict(),
  z.object({ type: z.literal('text'), text: z.string().trim().min(1).max(8000), language: languageSchema }).strict(),
  z.object({ type: z.literal('mode'), mode: modeSchema }).strict(),
  z.object({ type: z.literal('mute'), muted: z.boolean() }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
  z.object({ type: z.literal('end') }).strict(),
  z.object({ type: z.literal('playback'), itemId: z.string(), delivery: z.enum(['rendered', 'partial', 'interrupted']) }).strict(),
  z.object({ type: z.literal('signal'), target: z.enum(['guest', 'human']), data: z.unknown() }).strict(),
  /** The guest answers "Shall I send this to the Arbio team?" by tapping (docs/product/CONTRACTS.md §3b). */
  z.object({ type: z.literal('ticket_proposal_answer'), proposalId: z.string().min(1).max(120), confirm: z.boolean() }).strict(),
  audioFrameSchema
]);
export type ClientCommand = z.infer<typeof clientCommandSchema>;
/**
 * A ticket the agent wants to send, waiting for the guest's yes (FROZEN, CONTRACTS.md §3b).
 * awaiting_confirmation → (yes) sending → sent (ticketId set) | failed (still retrying in the
 * outbox: `retrying: true`) ; (no) declined. Text is guest-safe (code guard applied).
 */
export interface TicketProposal {
  id: string;
  title: string;
  summary: string;
  category: string;
  status: 'awaiting_confirmation' | 'sending' | 'sent' | 'failed' | 'declined';
  ticketId: string | null;
  /** The ticket's human number (1042, shown as #1042) once sent. Additive. */
  ticketNumber?: number | null;
  retrying: boolean;
  updatedAt: string;
}
export type ServerEvent =
  | { type: 'snapshot'; session: SessionSnapshot }
  | { type: 'ticket_proposal'; proposal: TicketProposal }
  | { type: 'guidance'; guidance: Guidance }
  /** @deprecated Never sent since v1 (local drafts are gone); kept until voice-client drops its handler. */
  | { type: 'case_draft'; draft: CaseDraftSnapshot }
  /** @deprecated Never sent since v1 (local ticket ids are gone); use `ticket_proposal` and `/guest/tickets`. */
  | { type: 'ticket_status'; tickets: GuestTicketStatusView[] }
  /** Execution trace for operators only (never guests). */
  | { type: 'trace'; step: ExecutionTraceStep }
  | { type: 'audio'; pcm: string; sampleRate: number; modeEpoch: number; itemId?: string; recipient: 'guest' | 'human'; source: 'arbio-station' | 'translation' }
  | { type: 'signal'; from: 'guest' | 'human'; data: unknown }
  | { type: 'error'; code: string; message: string }
  | { type: 'ready'; role: Role; room: RoomCredentials }
  | { type: 'stopped'; modeEpoch: number };

export interface AudioInput { pcm: Uint8Array; sampleRate: 16000 | 24000; sequence: number; modeEpoch: number; participantId: string; role: 'guest' | 'human'; }
export interface VoiceContextRequest { id: string; query: string; }
export interface VoiceContextResult { status: 'ok' | 'not_found' | 'error'; retryable: false; message: string; sources: SourceReference[]; }
export interface VoiceToolRequest { id: string; name: string; args: Record<string, unknown>; }
export interface VoiceToolResult {
  status: 'ok' | 'not_found' | 'error';
  retryable: false;
  message: string;
  data?: Record<string, unknown>;
  sources?: SourceReference[];
  cards?: ScreenCard[];
}
export interface ProviderCallbacks {
  onTranscript: (item: Omit<TranscriptItem, 'id' | 'sessionId' | 'revision' | 'timestamp'>) => void;
  onAudio: (audio: { pcm: Uint8Array; sampleRate: number; modeEpoch: number; recipient: 'guest' | 'human'; source: 'arbio-station' | 'translation'; itemId?: string }) => void;
  onHealth: (health: ProviderHealth) => void;
  onError: (error: { code: string; message: string }) => void;
  /** Model detected a barge-in; clear already queued recipient playback immediately. */
  onInterrupted?: () => void;
  /** A real model-issued read-only tool call, never an invented background call ID. */
  onContextRequest?: (request: VoiceContextRequest) => void;
  onContextCancelled?: (requestIds: string[]) => void;
  /** Extended read-only / draft tool calls (get_unit_context, get_stay_status, get_ticket_status, capture_case_update, search_public_web). */
  onToolRequest?: (request: VoiceToolRequest) => void;
  onToolCancelled?: (requestIds: string[]) => void;
}
export interface VoiceConnection {
  sendAudio(frame: AudioInput): void;
  sendText(text: string): void;
  guide(guidance: Guidance): void;
  provideContext?(requestId: string, result: VoiceContextResult): void;
  provideToolResult?(requestId: string, result: VoiceToolResult): void;
  restoreContext?(items: TranscriptItem[]): void;
  interrupt(): void;
  close(): Promise<void>;
}
export interface TranscriptionConnection { sendAudio(frame: AudioInput): void; close(): Promise<void>; }
export interface TranslationConnection { sendAudio(frame: AudioInput): void; interrupt(): void; close(): Promise<void>; }
export interface ProviderConfig {
  googleApiKey?: string; liveModel: string; supervisorModel: string; translationModel: string;
  decisionModel?: string;
  systemOneBackend?: 'auto' | 'systemone-http' | 'gemini-fast' | 'deterministic';
  systemOneUrl?: string; systemOneApiKey?: string; systemOneModel?: string;
  voiceName?: string; voiceTemperature?: number; liveApiVersion?: 'v1alpha' | 'v1beta';
  gradiumApiKey?: string; gradiumUrl?: string; vonageApplicationId?: string;
  /** Gradium S2S target voices by language (overrides the built-in catalog voices). */
  gradiumVoices?: Partial<Record<Language, string>>;
  vonagePrivateKey?: string; publicBaseUrl: string; qontextApiKey?: string;
  qontextApiUrl?: string; tavilyApiKey?: string;
}
export interface DocumentDisclosure { maySpeak: boolean; mayDisplay: boolean; }
export interface KnowledgeDocument { id: string; title: string; unitId: string; version: string; kind: 'house' | 'history'; pages: { page: number; text: string }[]; approved: boolean; createdAt: string; disclosure?: DocumentDisclosure; }
/**
 * Guest-scoped apartment facts for one session. In v1 the voice server answers it from the Arbio API
 * with the session's guest token (`/guest/guide`, `/guest/stay`); without a verified guest it is empty.
 */
export interface ContextRepository { search(query: string, unitId: string, sessionId?: string): Promise<SourceReference[]>; }
export interface SupervisorInput { session: SessionSnapshot; role: 'guest' | 'human'; text: string; sources: SourceReference[]; }
export interface SupervisorResult { action: Guidance['action']; text: string; sourceIds: string[]; uncertainties: string[]; screenCard?: ScreenCard; }
export * from './cases.js';
