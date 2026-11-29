import { z } from 'zod';
import { languageSchema, modeSchema, roleSchema } from '@arbio-station/voice-protocol';
import type { CoverageGap, Guidance, Language, Participant, ScreenCard, TranscriptItem } from '@arbio-station/voice-protocol';

/** Internal persisted records. Raw capability tokens are never part of these. */
export interface ParticipantRecord extends Participant { connected: boolean; leftAt?: string; }
export interface TranscriptRecord extends TranscriptItem { versionAt: number; supersededBy?: string; }
export type EventActor = 'guest' | 'human' | 'operator' | 'system' | 'provider';
export interface SessionEvent {
  id: string; at: string; type: string; actor: EventActor; modeEpoch: number;
  detail?: Record<string, string | number | boolean>;
}
/**
 * A token minted from a verified staff join grant (CONTRACTS.md §3): valid for this one session until
 * `expiresAt`. Only its SHA-256 hash is stored.
 */
export interface GrantedToken { role: 'human' | 'operator'; hash: string; expiresAt: string; staffId: string; name: string; }
export interface SessionRecord {
  id: string; unitId: string; reservationId?: string;
  /** Set when the guest token was verified against the API (`GET /guest/stay`). */
  verification?: 'guest_token';
  /** The unit's IANA time zone from `/guest/stay` (e.g. Europe/Berlin). */
  timeZone?: string;
  grantedTokens?: GrantedToken[]; createdAt: string; endedAt?: string; status: 'active' | 'ended';
  mode: 'ai' | 'direct' | 'translated'; modeEpoch: number; version: number;
  language: Language; humanLanguage: Language;
  transport: 'local' | 'vonage'; requestedTransport: 'local' | 'vonage'; vonageSessionId?: string;
  tokenHashes: { guest: string; human: string; operator: string };
  participants: ParticipantRecord[]; transcript: TranscriptRecord[]; guidance: Guidance[];
  cards: ScreenCard[]; gaps: CoverageGap[]; events: SessionEvent[]; lastActivityAt: string;
  storageLimited: boolean;
}

const iso = z.string().max(40);
const shortText = z.string().max(500);
const id = z.string().min(1).max(100);
const hex = z.string().regex(/^[0-9a-f]{64}$/);

const screenCardCategorySchema = z.enum(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house']);

const screenCardSchema = z.object({
  id, kind: z.enum(['instruction', 'source', 'notification', 'warning']), title: shortText, body: z.string().max(2_000),
  sourceIds: z.array(id).max(20), simulated: z.boolean().optional(),
  url: z.string().max(2_048).optional(),
  category: screenCardCategorySchema.optional(),
  items: z.array(shortText).max(8).optional()
}).strict();

const transcriptSchema = z.object({
  id, sessionId: id, participantId: id, role: z.union([roleSchema, z.literal('arbio-station'), z.literal('system')]),
  kind: z.enum(['original', 'assistant', 'translation', 'notice']), language: languageSchema,
  text: z.string().max(8_000), timestamp: iso, startMs: z.number().optional(), endMs: z.number().optional(),
  sourceIds: z.array(id).max(20), revision: z.number().int().nonnegative(), supersedes: id.optional(),
  delivery: z.enum(['received', 'generated', 'queued', 'rendered', 'partial', 'interrupted', 'unknown']),
  recipient: roleSchema.optional(), provider: shortText, modeEpoch: z.number().int().nonnegative(), final: z.boolean(),
  versionAt: z.number().int().nonnegative(), supersededBy: id.optional()
}).strict();

const guidanceSchema = z.object({
  id, sessionId: id, basedOnVersion: z.number().int().nonnegative(), modeEpoch: z.number().int().nonnegative(),
  action: z.enum(['answer', 'clarify', 'conflict', 'wait']), text: z.string().max(2_000),
  sourceIds: z.array(id).max(20), uncertainties: z.array(shortText).max(10), createdAt: iso,
  status: z.enum(['pending', 'applied', 'discarded']), discardReason: shortText.optional(), screenCard: screenCardSchema.optional()
}).strict();

const participantSchema = z.object({
  id, role: roleSchema, language: languageSchema, joinedAt: iso, muted: z.boolean(), connected: z.boolean(), leftAt: iso.optional()
}).strict();

const gapSchema = z.object({ id, startedAt: iso, endedAt: iso.optional(), participantId: id.optional(), reason: shortText }).strict();

const eventSchema = z.object({
  id, at: iso, type: z.string().max(80), actor: z.enum(['guest', 'human', 'operator', 'system', 'provider']),
  modeEpoch: z.number().int().nonnegative(),
  detail: z.record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean()])).optional()
}).strict();

const grantedTokenSchema = z.object({
  role: z.enum(['human', 'operator']), hash: hex, expiresAt: iso, staffId: z.string().min(1).max(120), name: z.string().max(120)
}).strict();

export const sessionRecordSchema = z.object({
  id, unitId: id, reservationId: z.string().min(1).max(120).optional(),
  verification: z.literal('guest_token').optional(), timeZone: z.string().min(1).max(64).optional(),
  grantedTokens: z.array(grantedTokenSchema).max(50).optional(), createdAt: iso, endedAt: iso.optional(), status: z.enum(['active', 'ended']), mode: modeSchema,
  modeEpoch: z.number().int().nonnegative(), version: z.number().int().nonnegative(), language: languageSchema,
  humanLanguage: languageSchema, transport: z.enum(['local', 'vonage']), requestedTransport: z.enum(['local', 'vonage']),
  vonageSessionId: z.string().max(200).optional(), tokenHashes: z.object({ guest: hex, human: hex, operator: hex }).strict(),
  participants: z.array(participantSchema).max(20), transcript: z.array(transcriptSchema).max(5_000),
  guidance: z.array(guidanceSchema).max(500), cards: z.array(screenCardSchema).max(50), gaps: z.array(gapSchema).max(500),
  events: z.array(eventSchema).max(2_000), lastActivityAt: iso, storageLimited: z.boolean()
}).strict();

