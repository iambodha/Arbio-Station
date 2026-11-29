import { z } from 'zod';
import { FeedbackSchema, ResolutionSchema } from '../entities/agent.js';
import { CaseNoteSchema, FollowupSchema, IncidentSchema, ProblemSchema } from '../entities/case.js';
import { ConversationSchema, ConversationTurnSchema } from '../entities/conversation.js';
import { PropertySchema, ReservationSchema } from '../entities/stay.js';
import { DomainEventSchema } from '../events.js';
import { PageMetaSchema, pageComponent } from '../pagination.js';
import {
  GuestCaseSchema,
  GuestNotificationSchema,
  GuestRequestSchema,
} from '../projections/guest.js';
import {
  ActionViewSchema,
  AgentRunSummarySchema,
  ApprovalCardSchema,
  EvidenceItemSchema,
  HistoricalConversationHitSchema,
  HistoricalResolutionHitSchema,
  OperationsRowSchema,
  OperationsViewSchema,
  TimelineItemSchema,
} from '../projections/staff.js';
import { component } from '../registry.js';
import { AdapterStatusSchema } from '../runtime.js';
import { ToolDescriptorSchema } from '../tools.js';
import { LearningSuggestionSchema, SavedViewSchema } from './bodies.js';

/** `{ data: T[], meta: { nextCursor, limit, hasMore } }` page components for every list endpoint. */
export const AdapterStatusPageSchema = pageComponent('AdapterStatus', AdapterStatusSchema);
export const ConversationPageSchema = pageComponent('Conversation', ConversationSchema);
export const ConversationTurnPageSchema = pageComponent('ConversationTurn', ConversationTurnSchema);
export const OperationsRowPageSchema = component(
  'OperationsRowPage',
  z.object({
    data: z.array(OperationsRowSchema),
    meta: PageMetaSchema.extend({
      total: z.number().int().min(0).optional(),
      viewCounts: z.partialRecord(OperationsViewSchema, z.number().int().min(0)).optional(),
    }),
  }),
  'Operations page. Optional counts apply current non-view filters; viewCounts counts each view. Absence means unavailable.',
);
export const TimelineItemPageSchema = pageComponent('TimelineItem', TimelineItemSchema);
export const CaseNotePageSchema = pageComponent('CaseNote', CaseNoteSchema);
export const SavedViewPageSchema = pageComponent('SavedView', SavedViewSchema);
export const ResolutionPageSchema = pageComponent('Resolution', ResolutionSchema);
export const ProblemPageSchema = pageComponent('Problem', ProblemSchema);
export const IncidentPageSchema = pageComponent('Incident', IncidentSchema);
export const ToolDescriptorPageSchema = pageComponent('ToolDescriptor', ToolDescriptorSchema);
export const ActionViewPageSchema = pageComponent('ActionView', ActionViewSchema);
export const ApprovalCardPageSchema = pageComponent('ApprovalCard', ApprovalCardSchema);
export const LearningSuggestionPageSchema = pageComponent(
  'LearningSuggestion',
  LearningSuggestionSchema,
);
export const AgentRunSummaryPageSchema = pageComponent('AgentRunSummary', AgentRunSummarySchema);
export const EvidenceItemPageSchema = pageComponent('EvidenceItem', EvidenceItemSchema);
export const HistoricalResolutionHitPageSchema = pageComponent(
  'HistoricalResolutionHit',
  HistoricalResolutionHitSchema,
);
export const HistoricalConversationHitPageSchema = pageComponent(
  'HistoricalConversationHit',
  HistoricalConversationHitSchema,
);
export const FeedbackPageSchema = pageComponent('Feedback', FeedbackSchema);
export const FollowupPageSchema = pageComponent('Followup', FollowupSchema);
export const GuestCasePageSchema = pageComponent('GuestCase', GuestCaseSchema);
export const GuestRequestPageSchema = pageComponent('GuestRequest', GuestRequestSchema);
export const GuestNotificationPageSchema = pageComponent(
  'GuestNotification',
  GuestNotificationSchema,
);
export const PropertyPageSchema = pageComponent('Property', PropertySchema);
export const ReservationPageSchema = pageComponent('Reservation', ReservationSchema);
export const DomainEventPageSchema = pageComponent('DomainEvent', DomainEventSchema);
