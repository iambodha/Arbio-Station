import { z } from 'zod';
import {
  caseDraftSnapshotSchema,
  caseFactSchema,
  casePhotoSchema,
  executionTraceStepSchema,
  guestTicketStatusViewSchema,
  kbUpdateDraftSchema,
  languageSchema,
  modeSchema,
  parentTicketSchema,
  proactiveSignalSchema,
  proposedActionSchema,
  roleSchema,
  subTicketSchema,
  type CaseDraftSnapshot,
  type ClientCommand,
  type DocumentDisclosure,
  type ExecutionTraceStep,
  type GuestTicketStatusView,
  type Guidance,
  type KbUpdateDraft,
  type KnowledgeDocument,
  type ParentTicket,
  type ProactiveSignal,
  type ProposedAction,
  type ServerEvent,
  type SessionCreated,
  type SessionSnapshot,
  type SubTicket
} from '@arbio-station/voice-contracts';

export type CaseFact = z.infer<typeof caseFactSchema>;
export type CasePhoto = z.infer<typeof casePhotoSchema>;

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

export const unitCatalogItemSchema = z.object({
  unitId: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  buildingId: z.string().min(1),
  buildingName: z.string().optional(),
  propertyName: z.string().optional(),
  activeReservationId: z.string().optional(),
  activeGuestFirstName: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  situationIds: z.array(z.string()).default([])
});
export type UnitCatalogItem = z.infer<typeof unitCatalogItemSchema>;

export const unitListResponseSchema = z.object({
  units: z.array(unitCatalogItemSchema)
});
export type UnitListResponse = z.infer<typeof unitListResponseSchema>;

export const caseDraftResponseSchema = z.object({
  draft: caseDraftSnapshotSchema,
  tickets: z.array(guestTicketStatusViewSchema).default([])
});
export type CaseDraftResponse = {
  draft: CaseDraftSnapshot;
  tickets: GuestTicketStatusView[];
};

export const caseDraftUpdateResponseSchema = z.object({
  draft: caseDraftSnapshotSchema
});
export type CaseDraftUpdateResponse = {
  draft: CaseDraftSnapshot;
};

export const casePhotoResponseSchema = z.object({
  draft: caseDraftSnapshotSchema,
  photo: casePhotoSchema
});
export type CasePhotoResponse = {
  draft: CaseDraftSnapshot;
  photo: CasePhoto;
};

export const caseSubmitResponseSchema = z.object({
  draft: caseDraftSnapshotSchema,
  guestTicket: guestTicketStatusViewSchema,
  ticket: parentTicketSchema.optional()
});
export type CaseSubmitResponse = {
  draft: CaseDraftSnapshot;
  guestTicket: GuestTicketStatusView;
  ticket?: ParentTicket;
};

export const ticketListResponseSchema = z.object({
  tickets: z.array(parentTicketSchema),
  kbDrafts: z.array(kbUpdateDraftSchema).default([])
});
export type TicketListResponse = {
  tickets: ParentTicket[];
  kbDrafts: KbUpdateDraft[];
};

export const actionApproveResponseSchema = z.object({
  ticket: parentTicketSchema,
  action: proposedActionSchema,
  unblockedSubTicketIds: z.array(z.string()).default([])
});
export type ActionApproveResponse = {
  ticket: ParentTicket;
  action: ProposedAction;
  unblockedSubTicketIds: string[];
};

export const actionRejectResponseSchema = z.object({
  ticket: parentTicketSchema,
  action: proposedActionSchema
});
export type ActionRejectResponse = {
  ticket: ParentTicket;
  action: ProposedAction;
};

export const subTicketStatusResponseSchema = z.object({
  ticket: parentTicketSchema,
  subTicket: subTicketSchema,
  unblockedSubTicketIds: z.array(z.string()).default([])
});
export type SubTicketStatusResponse = {
  ticket: ParentTicket;
  subTicket: SubTicket;
  unblockedSubTicketIds: string[];
};

export const ticketResolveResponseSchema = z.object({
  ticket: parentTicketSchema,
  kbDraft: kbUpdateDraftSchema.optional()
});
export type TicketResolveResponse = {
  ticket: ParentTicket;
  kbDraft?: KbUpdateDraft;
};

export const replayResponseSchema = z.object({
  ticket: parentTicketSchema,
  replayedEvent: z.string(),
  remainingEvents: z.number().int().nonnegative()
});
export type ReplayResponse = {
  ticket: ParentTicket;
  replayedEvent: string;
  remainingEvents: number;
};

export const proactiveScanResponseSchema = z.object({
  signals: z.array(proactiveSignalSchema)
});
export type ProactiveScanResponse = {
  signals: ProactiveSignal[];
};

export const proactiveTriggerResponseSchema = z.object({
  ticket: parentTicketSchema,
  created: z.boolean(),
  deduplicated: z.boolean().optional()
});
export type ProactiveTriggerResponse = {
  ticket: ParentTicket;
  created: boolean;
  deduplicated?: boolean;
};

export const situationSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  whatIsGoingOn: z.string(),
  whatCanStillHappenCount: z.number().int().nonnegative(),
  unitIds: z.array(z.string()).default([])
});
export type SituationSummary = z.infer<typeof situationSummarySchema>;

export const situationListResponseSchema = z.object({
  situations: z.array(situationSummarySchema)
});
export type SituationListResponse = {
  situations: SituationSummary[];
};

export const kbDraftResponseSchema = z.object({
  kbDraft: kbUpdateDraftSchema
});
export type KbDraftResponse = {
  kbDraft: KbUpdateDraft;
};

export const traceListResponseSchema = z.object({
  steps: z.array(executionTraceStepSchema)
});
export type TraceListResponse = {
  steps: ExecutionTraceStep[];
};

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

export function parseUnitListResponse(value: unknown): UnitListResponse {
  return unitListResponseSchema.parse(value);
}

export function parseUnitCatalog(value: unknown): UnitCatalogItem[] {
  if (Array.isArray(value)) return z.array(unitCatalogItemSchema).parse(value);
  return unitListResponseSchema.parse(value).units;
}

export function parseCaseDraftResponse(value: unknown): CaseDraftResponse {
  return caseDraftResponseSchema.parse(value);
}

export function parseCaseDraftUpdateResponse(value: unknown): CaseDraftUpdateResponse {
  return caseDraftUpdateResponseSchema.parse(value);
}

export function parseCasePhotoResponse(value: unknown): CasePhotoResponse {
  return casePhotoResponseSchema.parse(value);
}

export function parseCaseSubmitResponse(value: unknown): CaseSubmitResponse {
  return caseSubmitResponseSchema.parse(value);
}

export function parseTicketListResponse(value: unknown): TicketListResponse {
  return ticketListResponseSchema.parse(value);
}

export function parseActionApproveResponse(value: unknown): ActionApproveResponse {
  return actionApproveResponseSchema.parse(value);
}

export function parseActionRejectResponse(value: unknown): ActionRejectResponse {
  return actionRejectResponseSchema.parse(value);
}

export function parseSubTicketStatusResponse(value: unknown): SubTicketStatusResponse {
  return subTicketStatusResponseSchema.parse(value);
}

export function parseTicketResolveResponse(value: unknown): TicketResolveResponse {
  return ticketResolveResponseSchema.parse(value);
}

export function parseReplayResponse(value: unknown): ReplayResponse {
  return replayResponseSchema.parse(value);
}

export function parseProactiveScanResponse(value: unknown): ProactiveScanResponse {
  return proactiveScanResponseSchema.parse(value);
}

export function parseProactiveTriggerResponse(value: unknown): ProactiveTriggerResponse {
  return proactiveTriggerResponseSchema.parse(value);
}

export function parseSituationListResponse(value: unknown): SituationListResponse {
  return situationListResponseSchema.parse(value);
}

export function parseKbDraftResponse(value: unknown): KbDraftResponse {
  return kbDraftResponseSchema.parse(value);
}

export function parseTraceListResponse(value: unknown): { steps: ExecutionTraceStep[] } {
  return traceListResponseSchema.parse(value);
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
  caseDraftSnapshotSchema,
  documentDisclosureSchema,
  executionTraceStepSchema,
  guestTicketStatusViewSchema,
  kbUpdateDraftSchema,
  knowledgeDocumentSchema,
  parentTicketSchema,
  proactiveSignalSchema,
  screenCardSchema,
  sessionSnapshotSchema,
  serverEventSchema,
  sourceReferenceSchema
};
