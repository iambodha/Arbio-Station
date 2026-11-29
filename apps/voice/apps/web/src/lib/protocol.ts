import { z } from 'zod';
import {
  caseDraftSnapshotSchema,
  executionTraceStepSchema,
  guestTicketStatusViewSchema,
  languageSchema,
  modeSchema,
  roleSchema,
  type ClientCommand,
  type DocumentDisclosure,
  type Guidance,
  type KnowledgeDocument,
  type ServerEvent,
  type SessionCreated,
  type SessionSnapshot
} from '@arbio-station/voice-contracts';

const healthStateSchema = z.enum(['unconfigured', 'ready', 'connecting', 'active', 'degraded', 'failed']);

const providerHealthSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  configured: z.boolean(),
  state: healthStateSchema,
  detail: z.string().optional()
});

const participantSchema = z.object({
  id: z.string().min(1),
  role: roleSchema,
  language: languageSchema,
  joinedAt: z.string().min(1),
  muted: z.boolean()
});

const sourceReferenceSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  page: z.number().int().positive().optional(),
  unitId: z.string().min(1),
  version: z.string().min(1),
  excerpt: z.string(),
  kind: z.enum(['house', 'history', 'web']),
  maySpeak: z.boolean(),
  mayDisplay: z.boolean(),
  url: z.string().optional(),
  publishedAt: z.string().optional()
});

const screenCardSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['instruction', 'source', 'notification', 'warning']),
  title: z.string().min(1),
  body: z.string(),
  sourceIds: z.array(z.string()),
  simulated: z.boolean().optional(),
  url: z.string().optional(),
  category: z.enum(['weather', 'places', 'events', 'transit', 'practical', 'itinerary', 'action', 'house']).optional(),
  items: z.array(z.string()).optional()
});

const transcriptItemSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  participantId: z.string().min(1),
  role: z.union([roleSchema, z.literal('arbio-station'), z.literal('system')]),
  kind: z.enum(['original', 'assistant', 'translation', 'notice']),
  language: languageSchema,
  text: z.string(),
  timestamp: z.string().min(1),
  startMs: z.number().nonnegative().optional(),
  endMs: z.number().nonnegative().optional(),
  sourceIds: z.array(z.string()),
  revision: z.number().int().nonnegative(),
  supersedes: z.string().optional(),
  delivery: z.enum(['received', 'generated', 'queued', 'rendered', 'partial', 'interrupted', 'unknown']),
  recipient: roleSchema.optional(),
  provider: z.string().min(1),
  modeEpoch: z.number().int().nonnegative(),
  final: z.boolean()
});

const coverageGapSchema = z.object({
  id: z.string().min(1),
  startedAt: z.string().min(1),
  endedAt: z.string().optional(),
  participantId: z.string().optional(),
  reason: z.string().min(1)
});

const sessionSnapshotSchema = z.object({
  id: z.string().min(1),
  unitId: z.string().min(1),
  reservationId: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  status: z.enum(['active', 'ended']),
  mode: modeSchema,
  modeEpoch: z.number().int().nonnegative(),
  version: z.number().int().nonnegative(),
  language: languageSchema,
  humanLanguage: languageSchema,
  transport: z.enum(['local', 'vonage']),
  participants: z.array(participantSchema),
  transcript: z.array(transcriptItemSchema),
  cards: z.array(screenCardSchema),
  gaps: z.array(coverageGapSchema),
  providers: z.array(providerHealthSchema),
  demo: z.boolean()
});

const guidanceSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  basedOnVersion: z.number().int().nonnegative(),
  modeEpoch: z.number().int().nonnegative(),
  action: z.enum(['answer', 'clarify', 'conflict', 'wait']),
  text: z.string(),
  sourceIds: z.array(z.string()),
  uncertainties: z.array(z.string()),
  createdAt: z.string().min(1),
  status: z.enum(['pending', 'applied', 'discarded']),
  discardReason: z.string().optional(),
  screenCard: screenCardSchema.optional()
});

const documentDisclosureSchema = z.object({
  maySpeak: z.boolean(),
  mayDisplay: z.boolean()
}).strict() satisfies z.ZodType<DocumentDisclosure>;

const knowledgeDocumentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  unitId: z.string().min(1),
  version: z.string().min(1),
  kind: z.enum(['house', 'history']),
  pages: z.array(z.object({ page: z.number().int().positive(), text: z.string() })),
  approved: z.boolean(),
  createdAt: z.string().min(1),
  disclosure: documentDisclosureSchema.optional()
});

const roomCredentialsSchema = z.object({
  provider: z.enum(['local', 'vonage']),
  applicationId: z.string().optional(),
  sessionId: z.string().optional(),
  token: z.string().optional()
});

const serverEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), session: sessionSnapshotSchema }).strict(),
  z.object({ type: z.literal('guidance'), guidance: guidanceSchema }).strict(),
  // Legacy ticket and trace frames: the voice server no longer emits them and the console
  // ignores them. They are still decoded so a stale server never raises an error banner.
  z.object({ type: z.literal('case_draft'), draft: caseDraftSnapshotSchema }).strict(),
  z.object({ type: z.literal('ticket_status'), tickets: z.array(guestTicketStatusViewSchema) }).strict(),
  z.object({ type: z.literal('trace'), step: executionTraceStepSchema }).strict(),
  z.object({
    type: z.literal('audio'),
    pcm: z.string().min(1).max(2_000_000),
    sampleRate: z.number().int().min(8_000).max(96_000),
    modeEpoch: z.number().int().nonnegative(),
    itemId: z.string().min(1).optional(),
    recipient: z.enum(['guest', 'human']),
    source: z.enum(['arbio-station', 'translation'])
  }).strict(),
  z.object({ type: z.literal('signal'), from: z.enum(['guest', 'human']), data: z.unknown() }).strict(),
  z.object({ type: z.literal('error'), code: z.string().min(1), message: z.string().min(1) }).strict(),
  z.object({ type: z.literal('ready'), role: roleSchema, room: roomCredentialsSchema }).strict(),
  z.object({ type: z.literal('stopped'), modeEpoch: z.number().int().nonnegative() }).strict()
]);

const sessionAccessSchema = z.object({
  guest: z.string().min(16),
  human: z.string().min(16),
  operator: z.string().min(16)
});

const sessionCreatedSchema = z.object({
  session: sessionSnapshotSchema,
  tokens: sessionAccessSchema,
  links: z.object({ guest: z.string().url(), human: z.string().url(), operator: z.string().url() })
});

const providerHealthListSchema = z.object({ ok: z.literal(true), providers: z.array(providerHealthSchema) });
const guidanceListSchema = z.object({ guidance: z.array(guidanceSchema) });
const documentListSchema = z.object({ documents: z.array(knowledgeDocumentSchema) });

export function parseSessionSnapshot(value: unknown): SessionSnapshot {
  return sessionSnapshotSchema.parse(value);
}

export function parseSessionCreated(value: unknown): SessionCreated {
  return sessionCreatedSchema.parse(value);
}

export function parseServerEvent(value: unknown): ServerEvent {
  return serverEventSchema.parse(value);
}

export function parseGuidanceList(value: unknown): { guidance: Guidance[] } {
  return guidanceListSchema.parse(value);
}

export function parseKnowledgeDocument(value: unknown): KnowledgeDocument {
  return knowledgeDocumentSchema.parse(value);
}

export function parseDocumentList(value: unknown): { documents: KnowledgeDocument[] } {
  return documentListSchema.parse(value);
}

export function parseProviderHealthList(value: unknown): z.infer<typeof providerHealthListSchema> {
  return providerHealthListSchema.parse(value);
}

export function encodeClientCommand(command: ClientCommand): string {
  return JSON.stringify(command);
}

export function decodeServerEventFrame(frame: string): ServerEvent | null {
  try {
    const parsed: unknown = JSON.parse(frame);
    const result = serverEventSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export {
  documentDisclosureSchema,
  knowledgeDocumentSchema,
  screenCardSchema,
  sessionSnapshotSchema,
  serverEventSchema,
  sourceReferenceSchema
};
