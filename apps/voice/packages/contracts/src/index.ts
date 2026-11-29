import { z } from 'zod';
import type { CaseDraftSnapshot, ExecutionTraceStep, GuestTicketStatusView } from './cases.js';

export const languageSchema = z.enum(['en', 'de', 'fr', 'it']);
export const LanguageSchema = languageSchema;
export type Language = z.infer<typeof languageSchema>;

export function parseContractLanguage(raw: unknown): Language | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  const base = trimmed.split(/[-_]/)[0] ?? '';
  const parsed = languageSchema.safeParse(base);
  return parsed.success ? parsed.data : undefined;
}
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
  gaps: CoverageGap[]; providers: ProviderHealth[]; demo: boolean;
}
export interface SessionAccess { guest: string; human: string; operator: string; }
export interface SessionCreated { session: SessionSnapshot; tokens: SessionAccess; links: Record<Role, string>; }
export interface RoomCredentials { provider: 'local' | 'vonage'; applicationId?: string; sessionId?: string; token?: string; }
export const unitIdParamSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i);
export const conversationIdParamSchema = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9._:-]+$/);
export const createSessionSchema = z.object({
  language: languageSchema.default('en'),
  humanLanguage: languageSchema.default('de'),
  transport: z.enum(['local', 'vonage']).default('local'),
  unitId: unitIdParamSchema.optional(),
  reservationId: z.string().min(1).max(120).optional(),
  conversationId: conversationIdParamSchema.optional()
}).strict();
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
  audioFrameSchema
]);
export type ClientCommand = z.infer<typeof clientCommandSchema>;
export type ServerEvent =
  | { type: 'snapshot'; session: SessionSnapshot }
  | { type: 'guidance'; guidance: Guidance }
  | { type: 'case_draft'; draft: CaseDraftSnapshot }
  | { type: 'ticket_status'; tickets: GuestTicketStatusView[] }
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
  /** All PCM and transcript chunks for one generated utterance have arrived. */
  onOutputComplete?: () => void;
  /** Model detected a barge-in; clear already queued recipient playback immediately. */
  onInterrupted?: () => void;
  /** A real model-issued read-only tool call, never an invented background call ID. */
  onContextRequest?: (request: VoiceContextRequest) => void;
  onContextCancelled?: (requestIds: string[]) => void;
  /** Extended read-only tool calls (get_unit_context, get_stay_status, search_public_web, inspect_public_page, pin_guest_card). Never ticket writes. */
  onToolRequest?: (request: VoiceToolRequest) => void;
  onToolCancelled?: (requestIds: string[]) => void;
}
export interface VoiceConnection {
  sendAudio(frame: AudioInput): void;
  sendText(text: string): void;
  guide(guidance: Guidance): void;
  /**
   * Relay a confirmed Station line (from the central API) to the guest now: the model speaks it
   * as the next assistant turn, without adding promises. Deferred while the guest is speaking.
   */
  announce?(text: string, modeEpoch: number): void;
  provideContext?(requestId: string, result: VoiceContextResult): void;
  provideToolResult?(requestId: string, result: VoiceToolResult): void;
  restoreContext?(items: TranscriptItem[]): void;
  interrupt(): void;
  close(): Promise<void>;
}
export interface TranscriptionConnection { sendAudio(frame: AudioInput): void; close(): Promise<void>; }
export interface TranslationConnection { sendAudio(frame: AudioInput): void; interrupt(): void; close(): Promise<void>; }
export type VoicePipelineMode = 'gemini_live' | 'gradium';
export interface ProviderConfig {
  /** Central owns replies; Live only speaks explicitly announced central responses. */
  centralAuthority?: boolean;
  googleApiKey?: string; liveModel: string; supervisorModel: string; translationModel: string;
  decisionModel?: string;
  /** Feature flag: 'gemini_live' (default) vs 'gradium' (Gradium STT -> Gemini Flash LLM -> Gradium TTS). */
  voicePipeline?: VoicePipelineMode;
  /** Gemini Flash model for the Gradium cascaded voice pipeline (falls back to supervisorModel). */
  gradiumLlmModel?: string;
  /** Optional Gradium TTS voice_id override for the cascaded voice pipeline. */
  gradiumVoiceId?: string;
  /** Feature flag: enables Vonage Video Audio Connector bidirectional PCM16 WebSocket streaming (default false). */
  vonageAudioConnectorEnabled?: boolean;
  /** Public wss:// callback endpoint for Vonage Video Audio Connector when enabled. */
  vonageAudioConnectorWsUrl?: string;
  systemOneBackend?: 'auto' | 'systemone-http' | 'gemini-fast' | 'deterministic';
  systemOneUrl?: string; systemOneApiKey?: string; systemOneModel?: string;
  voiceName?: string; voiceTemperature?: number; liveApiVersion?: 'v1alpha' | 'v1beta';
  gradiumApiKey?: string; gradiumUrl?: string; vonageApplicationId?: string;
  vonagePrivateKey?: string; publicBaseUrl: string; qontextApiKey?: string;
  qontextApiUrl?: string; tavilyApiKey?: string;
}
export interface DocumentDisclosure { maySpeak: boolean; mayDisplay: boolean; }
export interface KnowledgeDocument { id: string; title: string; unitId: string; version: string; kind: 'house' | 'history'; pages: { page: number; text: string }[]; approved: boolean; createdAt: string; disclosure?: DocumentDisclosure; }
export interface ContextRepository { search(query: string, unitId: string): Promise<SourceReference[]>; list(unitId: string): Promise<KnowledgeDocument[]>; ingestPdf(bytes: Uint8Array, input: { title: string; unitId: string }): Promise<KnowledgeDocument>; approve(id: string, unitId: string, disclosure?: DocumentDisclosure): Promise<KnowledgeDocument>; }
export interface SupervisorInput { session: SessionSnapshot; role: 'guest' | 'human'; text: string; sources: SourceReference[]; }
export interface SupervisorResult { action: Guidance['action']; text: string; sourceIds: string[]; uncertainties: string[]; screenCard?: ScreenCard; }
export * from './cases.js';
