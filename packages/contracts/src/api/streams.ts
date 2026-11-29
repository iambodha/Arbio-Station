import { z } from 'zod';
import { AgentRunSchema, AgentRunStepSchema } from '../entities/agent.js';
import {
  ConversationCapabilitiesSchema,
  ConversationScopeSchema,
  ConversationTurnSchema,
  HandoffSchema,
} from '../entities/conversation.js';
import {
  eventEnvelopeFields,
  hasMatchingEventId,
  hasMatchingEventMetadata,
} from '../event-envelope.js';
import { DomainEventSchema, DomainEventTypeSchema } from '../events.js';
import {
  ActionIdSchema,
  CaseIdSchema,
  ConversationIdSchema,
  EventIdSchema,
  EvidenceIdSchema,
  IncidentIdSchema,
  ProblemIdSchema,
  RunIdSchema,
  SourceIdSchema,
  StreamCursorSchema,
  ToolIdSchema,
  TurnIdSchema,
} from '../ids.js';
import { LanguageTagSchema, UtcTimestampSchema } from '../primitives.js';
import { GuestCardSchema, GuestCaseSchema, GuestNotificationSchema } from '../projections/guest.js';
import { GuestActionNoticeSchema } from '../projections/staff.js';
import { component } from '../registry.js';

/**
 * SSE convention (ADR 0005). Every frame is
 *
 *   id: <StreamCursor>
 *   event: <type>
 *   data: {"id": "<StreamCursor>", "type": "<type>", "occurredAt": "...", "data": {...}}
 *
 * Frames also carry eventId = id and resource/action derived from type (change notices use data.eventType).
 * Reconnect with `Last-Event-ID: <cursor>` (or `?cursor=` on first connect) to replay every
 * frame after it; replay never re-runs actions. Clients dedupe presentation by `id`.
 * Keep-alive: an SSE comment line (`: ping`) every 15 s. Audiences:
 * - conversation streams (voice/web/guest participants): ConversationStreamEvent, guest-safe
 * - agent streams (staff copilot / run progress): AgentStreamEvent
 * - guest stream (guest portal): GuestStreamEvent, guest-safe
 * - staff case stream: DomainEventFrame; staff firehose: ChangeNoticeFrame (ids only)
 */

const frame = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z
    .object({
      ...eventEnvelopeFields(type, StreamCursorSchema),
      occurredAt: UtcTimestampSchema,
      data,
    })
    .refine(hasMatchingEventId, { path: ['eventId'], message: 'eventId must equal id' });

/** Pascal name for a stream frame: ("Conversation", "turn.accepted") → ConversationTurnAcceptedFrame. */
const frameName = (prefix: string, type: string): string =>
  `${prefix}${type
    .split(/[._]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')}Frame`;

const named = <T extends string, D extends z.ZodType>(
  prefix: string,
  type: T,
  data: D,
  doc: string,
) => component(frameName(prefix, type), frame(type, data), doc);

const guestAction = <T extends string>(type: T, doc: string) =>
  named('Conversation', type, GuestActionNoticeSchema, doc);

export const ConversationTurnAcceptedFrameSchema = named(
  'Conversation',
  'turn.accepted',
  z.object({
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    revision: z.number().int().min(1),
    duplicate: z.boolean(),
    caseIds: z.array(CaseIdSchema),
    problemIds: z.array(ProblemIdSchema),
  }),
  'A turn was durably accepted.',
);

export const ConversationResponseDeltaFrameSchema = named(
  'Conversation',
  'response.delta',
  z.object({
    runId: RunIdSchema,
    turnId: TurnIdSchema.describe('The assistant turn being produced.'),
    seq: z.number().int().min(1),
    delta: z.string().max(2000),
  }),
  'Incremental assistant text (may be discarded if superseded).',
);

export const ConversationResponseFinalFrameSchema = named(
  'Conversation',
  'response.final',
  z.object({
    sourceTurnId: TurnIdSchema.optional().describe(
      'Guest turn whose POST must be acknowledged before speech.',
    ),
    runId: RunIdSchema,
    turnId: TurnIdSchema,
    text: z.string().max(4000),
    language: LanguageTagSchema,
    cards: z.array(GuestCardSchema),
    sourceIds: z.array(SourceIdSchema).describe('Guest-visible sources backing the answer.'),
  }),
  'Final assistant response to speak/show.',
);

export const ConversationClarificationRequiredFrameSchema = named(
  'Conversation',
  'clarification.required',
  z.object({
    runId: RunIdSchema.nullable().describe(
      'null when the question comes from intake (correlation or confirm-before-case), not a planner run.',
    ),
    turnId: TurnIdSchema,
    question: z.string().max(1000),
    options: z.array(z.string().max(200)).max(6),
    caseId: CaseIdSchema.nullable(),
  }),
  'The planner needs an answer before continuing (e.g. which issue a "fixed" refers to).',
);

export const ConversationCaseLinkedFrameSchema = named(
  'Conversation',
  'case.linked',
  z.object({
    caseId: CaseIdSchema,
    problemId: ProblemIdSchema.nullable(),
    guestCase: GuestCaseSchema,
  }),
  'The conversation now contributes to this case.',
);

export const ConversationCaseUpdatedFrameSchema = named(
  'Conversation',
  'case.updated',
  z.object({ caseId: CaseIdSchema, guestCase: GuestCaseSchema }),
  'Guest-visible case status changed.',
);

export const ConversationActionProposedFrameSchema = guestAction(
  'action.proposed',
  'An action was proposed (guest-safe summary).',
);

export const ConversationActionAuthorizedFrameSchema = guestAction(
  'action.authorized',
  'An action was authorized and is queued.',
);

export const ConversationActionExecutionStartedFrameSchema = guestAction(
  'action.execution_started',
  'An action is being carried out (not yet confirmed).',
);

export const ConversationActionExecutionConfirmedFrameSchema = guestAction(
  'action.execution_confirmed',
  'An action is confirmed by a receipt/assertion.',
);

export const ConversationActionExecutionFailedFrameSchema = guestAction(
  'action.execution_failed',
  'An action failed.',
);

export const ConversationActionExecutionUnknownFrameSchema = guestAction(
  'action.execution_unknown',
  'Outcome unknown; being checked. Never say it worked.',
);

export const ConversationApprovalRequiredFrameSchema = named(
  'Conversation',
  'approval.required',
  z.object({
    caseId: CaseIdSchema,
    actionId: ActionIdSchema,
    guestSummary: z.string().max(500).describe('e.g. "A colleague is reviewing this now."'),
  }),
  'A human must approve before Station proceeds.',
);

export const ConversationHandoffRequiredFrameSchema = named(
  'Conversation',
  'handoff.required',
  z.object({
    sourceTurnId: TurnIdSchema.optional(),
    handoff: HandoffSchema,
    guestMessage: z.string().max(500),
  }),
  'A human takes over / will call back.',
);

export const ConversationRunStartedFrameSchema = named(
  'Conversation',
  'run.started',
  z.object({ runId: RunIdSchema }),
  'Station started working on the latest turn.',
);

export const ConversationRunCompletedFrameSchema = named(
  'Conversation',
  'run.completed',
  z.object({ runId: RunIdSchema }),
  'Station finished processing (follow-up work may continue as jobs).',
);

export const ConversationRunFailedFrameSchema = named(
  'Conversation',
  'run.failed',
  z.object({
    sourceTurnId: TurnIdSchema.optional(),
    runId: RunIdSchema,
    degraded: z.boolean(),
    guestMessage: z.string().max(500).nullable(),
  }),
  'Processing failed; voice must say so (pending/degraded), never invent success.',
);

export const ConversationIdentityVerifiedFrameSchema = named(
  'Conversation',
  'identity.verified',
  z.object({ scope: ConversationScopeSchema, capabilities: ConversationCapabilitiesSchema }),
  'The caller was verified; scope/capabilities changed.',
);

export const ConversationIdentityExpiredFrameSchema = named(
  'Conversation',
  'identity.expired',
  z.object({ scope: ConversationScopeSchema, capabilities: ConversationCapabilitiesSchema }),
  'Verification expired or was revoked; stop disclosing stay details.',
);

export const ConversationConversationEndedFrameSchema = named(
  'Conversation',
  'conversation.ended',
  z.object({ reason: z.string().max(64) }),
  'The conversation was closed.',
);

export const CONVERSATION_STREAM_EVENTS = [
  ConversationTurnAcceptedFrameSchema,
  ConversationResponseDeltaFrameSchema,
  ConversationResponseFinalFrameSchema,
  ConversationClarificationRequiredFrameSchema,
  ConversationCaseLinkedFrameSchema,
  ConversationCaseUpdatedFrameSchema,
  ConversationActionProposedFrameSchema,
  ConversationActionAuthorizedFrameSchema,
  ConversationActionExecutionStartedFrameSchema,
  ConversationActionExecutionConfirmedFrameSchema,
  ConversationActionExecutionFailedFrameSchema,
  ConversationActionExecutionUnknownFrameSchema,
  ConversationApprovalRequiredFrameSchema,
  ConversationHandoffRequiredFrameSchema,
  ConversationRunStartedFrameSchema,
  ConversationRunCompletedFrameSchema,
  ConversationRunFailedFrameSchema,
  ConversationIdentityVerifiedFrameSchema,
  ConversationIdentityExpiredFrameSchema,
  ConversationConversationEndedFrameSchema,
] as const;

type ConversationFrame = (typeof CONVERSATION_STREAM_EVENTS)[number];
export const ConversationStreamEventSchema = component(
  'ConversationStreamEvent',
  z.discriminatedUnion('type', [...CONVERSATION_STREAM_EVENTS] as unknown as [
    ConversationFrame,
    ...ConversationFrame[],
  ]),
  'Guest-safe conversation stream frame (S2 contract). Never carries access codes, staff-only evidence or tool internals.',
);
export type ConversationStreamEvent = z.infer<typeof ConversationStreamEventSchema>;
export const CONVERSATION_STREAM_EVENT_TYPES = CONVERSATION_STREAM_EVENTS.map(
  (s) => s.shape.type.value,
) as readonly ConversationStreamEvent['type'][];

export const AgentRunStartedFrameSchema = named(
  'Agent',
  'run.started',
  z.object({ run: AgentRunSchema }),
  'Run started.',
);

export const AgentRunStepFrameSchema = named(
  'Agent',
  'run.step',
  z.object({ runId: RunIdSchema, step: AgentRunStepSchema }),
  'Progress: searching, reading, proposing, waiting (S-009).',
);

export const AgentRunCompletedFrameSchema = named(
  'Agent',
  'run.completed',
  z.object({ run: AgentRunSchema }),
  'Run completed.',
);

export const AgentRunFailedFrameSchema = named(
  'Agent',
  'run.failed',
  z.object({
    sourceTurnId: TurnIdSchema.optional(),
    run: AgentRunSchema,
  }),
  'Run failed.',
);

export const AgentCopilotDeltaFrameSchema = named(
  'Agent',
  'copilot.delta',
  z.object({
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema,
    runId: RunIdSchema,
    seq: z.number().int().min(1),
    delta: z.string().max(2000),
  }),
  'Incremental copilot answer text.',
);

export const AgentCopilotMessageFrameSchema = named(
  'Agent',
  'copilot.message',
  z.object({
    conversationId: ConversationIdSchema,
    turn: ConversationTurnSchema,
    runId: RunIdSchema,
    citations: z.array(
      z.object({
        evidenceId: EvidenceIdSchema,
        sourceId: SourceIdSchema,
        title: z.string().max(300),
      }),
    ),
    unsupportedClaims: z
      .array(z.string().max(500))
      .describe('Claims the citation validator could not ground (A-024); shown flagged.'),
    proposedActionIds: z.array(ActionIdSchema),
  }),
  'Final copilot answer with evidence links.',
);

export const AgentActionProposedFrameSchema = named(
  'Agent',
  'action.proposed',
  z.object({
    actionId: ActionIdSchema,
    caseId: CaseIdSchema,
    toolId: ToolIdSchema,
    inputPreview: z.string().max(1000),
  }),
  'The run proposed an action (see approvals/actions for the decision).',
);

export const AGENT_STREAM_EVENTS = [
  AgentRunStartedFrameSchema,
  AgentRunStepFrameSchema,
  AgentRunCompletedFrameSchema,
  AgentRunFailedFrameSchema,
  AgentCopilotDeltaFrameSchema,
  AgentCopilotMessageFrameSchema,
  AgentActionProposedFrameSchema,
] as const;

type AgentFrame = (typeof AGENT_STREAM_EVENTS)[number];
export const AgentStreamEventSchema = component(
  'AgentStreamEvent',
  z.discriminatedUnion('type', [...AGENT_STREAM_EVENTS] as unknown as [
    AgentFrame,
    ...AgentFrame[],
  ]),
  'Staff-facing agent run / copilot stream frame.',
);
export type AgentStreamEvent = z.infer<typeof AgentStreamEventSchema>;

export const GuestCaseUpdatedFrameSchema = named(
  'Guest',
  'case.updated',
  z.object({ guestCase: GuestCaseSchema }),
  'One of my cases changed.',
);

export const GuestNotificationCreatedFrameSchema = named(
  'Guest',
  'notification.created',
  z.object({ notification: GuestNotificationSchema }),
  'New in-app notification.',
);

export const GuestAccessRevokedFrameSchema = named(
  'Guest',
  'access.revoked',
  z.object({ reason: z.enum(['token_revoked', 'stay_ended']) }),
  'The guest credential no longer works; show sign-in/recovery.',
);

export const GUEST_STREAM_EVENTS = [
  GuestCaseUpdatedFrameSchema,
  GuestNotificationCreatedFrameSchema,
  GuestAccessRevokedFrameSchema,
] as const;

type GuestFrame = (typeof GUEST_STREAM_EVENTS)[number];
export const GuestStreamEventSchema = component(
  'GuestStreamEvent',
  z.discriminatedUnion('type', [...GUEST_STREAM_EVENTS] as unknown as [
    GuestFrame,
    ...GuestFrame[],
  ]),
  'Guest portal stream frame (replaces 5 s polling).',
);
export type GuestStreamEvent = z.infer<typeof GuestStreamEventSchema>;

export const DomainEventFrameSchema = component(
  'DomainEventFrame',
  z
    .object({
      id: StreamCursorSchema,
      eventId: StreamCursorSchema,
      type: DomainEventTypeSchema,
      resource: z.string().min(1),
      action: z.string().min(1),
      occurredAt: UtcTimestampSchema,
      data: DomainEventSchema,
    })
    .refine(hasMatchingEventId, { path: ['eventId'], message: 'eventId must equal id' })
    .refine(hasMatchingEventMetadata, { message: 'resource/action must match type' })
    .refine((frame) => frame.type === frame.data.type, {
      path: ['type'],
      message: 'Frame type must match domain event type',
    }),
  'Staff case stream frame: the full domain event (staff audience, permission-filtered).',
);
export type DomainEventFrame = z.infer<typeof DomainEventFrameSchema>;

export const ChangeNoticeFrameSchema = component(
  'ChangeNoticeFrame',
  z
    .object({
      id: StreamCursorSchema,
      eventId: StreamCursorSchema,
      type: z.literal('change'),
      resource: z.string().min(1),
      action: z.string().min(1),
      occurredAt: UtcTimestampSchema,
      data: z.object({
        eventId: EventIdSchema,
        eventType: DomainEventTypeSchema,
        resource: z.string().min(1),
        action: z.string().min(1),
        streamId: z.string().max(100),
        caseId: CaseIdSchema.nullable(),
        conversationId: ConversationIdSchema.nullable(),
        incidentId: IncidentIdSchema.nullable(),
      }),
    })
    .refine(hasMatchingEventId, { path: ['eventId'], message: 'eventId must equal id' })
    .refine((frame) => hasMatchingEventMetadata({ ...frame, type: frame.data.eventType }), {
      message: 'resource/action must match data.eventType',
    })
    .refine((frame) => hasMatchingEventMetadata({ ...frame.data, type: frame.data.eventType }), {
      path: ['data'],
      message: 'resource/action must match eventType',
    }),
  'Staff firehose frame: ids only, for cache invalidation of the operations table.',
);
export type ChangeNoticeFrame = z.infer<typeof ChangeNoticeFrameSchema>;
