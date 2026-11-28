import { z } from 'zod';
import { ActorRefSchema, GuestVerificationSchema } from '../actor.js';
import { EscalationReasonSchema } from '../escalation.js';
import {
  AttachmentIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  GuestIdSchema,
  HandoffIdSchema,
  ProblemIdSchema,
  PropertyIdSchema,
  ReservationIdSchema,
  TenantIdSchema,
  TurnIdSchema,
  UnitIdSchema,
  UtteranceIdSchema,
} from '../ids.js';
import { LanguageTagSchema, UtcTimestampSchema } from '../primitives.js';
import { component } from '../registry.js';

export const ConversationChannelSchema = component(
  'ConversationChannel',
  z.enum([
    'voice',
    'web_chat',
    'staff_copilot',
    'sms',
    'whatsapp',
    'email',
    'ota_message',
    'phone',
  ]),
  'Where a conversation happens. All channels share one conversation model (D-003, I-003).',
);
export type ConversationChannel = z.infer<typeof ConversationChannelSchema>;

/** Authoritative scope of a conversation, derived centrally from credentials (V-008). */
export const ConversationScopeSchema = component(
  'ConversationScope',
  z.object({
    verification: z
      .enum(['verified', 'unverified', 'staff'])
      .describe('unverified = no reservation-bound credential yet (e.g. unknown caller).'),
    guestVerification: GuestVerificationSchema.nullable(),
    reservationId: ReservationIdSchema.nullable(),
    unitId: UnitIdSchema.nullable(),
    propertyId: PropertyIdSchema.nullable(),
    guestId: GuestIdSchema.nullable(),
    caseId: CaseIdSchema.nullable().describe('Set for staff_copilot conversations (case-bound).'),
    expiresAt: UtcTimestampSchema.nullable().describe('When the verification lapses.'),
  }),
  'Authoritative tenant/reservation/unit scope of a conversation. Never taken from the caller.',
);
export type ConversationScope = z.infer<typeof ConversationScopeSchema>;

export const ConversationCapabilitiesSchema = component(
  'ConversationCapabilities',
  z.object({
    discloseStayDetails: z.boolean().describe('May the assistant talk about this stay.'),
    discloseAccessDetails: z
      .boolean()
      .describe('Always false for model output; access codes only via backup-code reveal.'),
    requestActions: z.boolean().describe('May turns lead to operational actions.'),
    requestBackupAccess: z.boolean(),
  }),
  'What the assistant may do/disclose in this conversation, given its scope.',
);
export type ConversationCapabilities = z.infer<typeof ConversationCapabilitiesSchema>;

export const ConversationSchema = component(
  'Conversation',
  z.object({
    id: ConversationIdSchema,
    tenantId: TenantIdSchema,
    channel: ConversationChannelSchema,
    status: z.enum(['active', 'handed_off', 'ended']),
    scope: ConversationScopeSchema,
    language: LanguageTagSchema.nullable(),
    provider: z
      .object({
        name: z.string().min(1).max(64).describe('e.g. gemini_live, vonage, twilio.'),
        sessionRef: z.string().min(1).max(200),
      })
      .nullable(),
    startedBy: ActorRefSchema,
    startedAt: UtcTimestampSchema,
    lastTurnAt: UtcTimestampSchema.nullable(),
    endedAt: UtcTimestampSchema.nullable(),
    endReason: z.string().max(64).nullable(),
    caseIds: z.array(CaseIdSchema).describe('Cases this conversation is linked to.'),
    turnCount: z.number().int().min(0),
  }),
  'A conversation on any channel (voice, web, staff copilot, messaging).',
);
export type Conversation = z.infer<typeof ConversationSchema>;

export const TurnSpeakerSchema = component(
  'TurnSpeaker',
  z.enum(['guest', 'assistant', 'staff', 'system']),
  'Who spoke a turn.',
);

export const TurnTextSchema = component(
  'TurnText',
  z.object({
    original: z.string().min(1).max(8000).describe('Exactly what was said/written.'),
    language: LanguageTagSchema.nullable().describe('Detected language of original.'),
    translation: z
      .object({
        text: z.string().min(1).max(8000),
        language: LanguageTagSchema,
        provider: z.string().max(64).nullable(),
      })
      .nullable()
      .describe('Normalized translation, stored separately from the original (V-007).'),
  }),
  'Original text plus optional translation.',
);

/** Explicit, button-driven guest signal about a NAMED case (never inferred from regex). */
export const GuestSignalSchema = component(
  'GuestSignal',
  z.object({
    kind: z.enum([
      'confirm_fixed',
      'still_broken',
      'confirm_move',
      'decline_move',
      'request_human',
    ]),
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema.nullable(),
  }),
  'A structured guest signal about a specific case (UI button). State-changing guest input must name its case (A-014, A-021).',
);
export type GuestSignal = z.infer<typeof GuestSignalSchema>;

export const ConversationTurnSchema = component(
  'ConversationTurn',
  z.object({
    id: TurnIdSchema,
    conversationId: ConversationIdSchema,
    revision: z.number().int().min(1),
    speaker: TurnSpeakerSchema,
    speakerRef: ActorRefSchema,
    text: TurnTextSchema,
    final: z.boolean().describe('false = provisional (never planned on).'),
    signal: GuestSignalSchema.nullable(),
    about: z
      .object({ caseId: CaseIdSchema.nullable(), problemId: ProblemIdSchema.nullable() })
      .describe('Case/problem the client UI was showing when the turn was made (a hint).'),
    observedAt: UtcTimestampSchema.describe('When the client observed the turn.'),
    acceptedAt: UtcTimestampSchema.describe('When Station durably stored it.'),
    audio: z
      .object({
        startMs: z.number().int().min(0),
        endMs: z.number().int().min(0),
        attachmentId: AttachmentIdSchema.nullable(),
      })
      .nullable(),
    asr: z
      .object({
        provider: z.string().max(64),
        model: z.string().max(100).nullable(),
        confidence: z.number().min(0).max(1).nullable(),
      })
      .nullable(),
    supersedesRevision: z.number().int().min(1).nullable(),
    supersededByRevision: z.number().int().min(1).nullable(),
    attachmentIds: z.array(AttachmentIdSchema),
  }),
  'One persisted conversation turn (revisioned). Original text is the evidence; translations are separate.',
);
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

export const AttachmentSchema = component(
  'Attachment',
  z.object({
    id: AttachmentIdSchema,
    tenantId: TenantIdSchema,
    conversationId: ConversationIdSchema.nullable(),
    caseId: CaseIdSchema.nullable(),
    purpose: z.enum(['problem_photo', 'document', 'audio_recording', 'receipt']),
    mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
    sizeBytes: z.number().int().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    status: z.enum(['pending_upload', 'scanning', 'available', 'quarantined', 'rejected']),
    retention: z.enum(['case_lifetime', 'short_30d', 'audio_7d']),
    uploadedBy: ActorRefSchema,
    createdAt: UtcTimestampSchema,
  }),
  'A private, case/conversation-bound file (G-007). Content only via short-lived signed URLs.',
);
export type Attachment = z.infer<typeof AttachmentSchema>;

export const DeliveryEventSchema = component(
  'DeliveryEvent',
  z.object({
    utteranceId: UtteranceIdSchema,
    turnId: TurnIdSchema.nullable(),
    state: z.enum(['queued', 'rendered', 'interrupted', 'failed']),
    at: UtcTimestampSchema,
    mode: z.enum(['ai', 'direct', 'translated']),
    epoch: z.number().int().min(0),
    cancellationRef: z.string().max(200).nullable(),
  }),
  '"Generated" vs "the guest heard it": playback receipt for one assistant utterance.',
);
export type DeliveryEvent = z.infer<typeof DeliveryEventSchema>;

export const HandoffSchema = component(
  'Handoff',
  z.object({
    id: HandoffIdSchema,
    conversationId: ConversationIdSchema,
    state: z.enum(['requested', 'accepted', 'callback_scheduled', 'completed', 'cancelled']),
    reason: EscalationReasonSchema,
    requestedAt: UtcTimestampSchema,
    expectedBy: UtcTimestampSchema.nullable().describe('When a human will pick up / call back.'),
    caseId: CaseIdSchema.nullable(),
  }),
  'Human handoff of a conversation (V-012). Central owns the callback task.',
);
export type Handoff = z.infer<typeof HandoffSchema>;
