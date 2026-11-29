import { z } from 'zod';
import { ActionParamsSchema, ApproverSchema, IsoSchema, ReservationIdSchema } from './common.js';
import { ProposedCaseSchema, SubticketDraftSchema } from './drafts.js';
import { ActionTypeSchema, PrioritySchema, TeamIdSchema, TierSchema } from './enums.js';
import { PriorityAssessmentSchema, ReasonSchema, SourceRefSchema } from './priority.js';

/**
 * Agent proposals, decision cards and human decisions. FROZEN after step 0.
 * The agent only proposes; humans decide ("read and confirm"); the core enforces tiers.
 */

/** One concrete thing a proposal would do. Each maps to core commands when confirmed. */
export const ProposalStepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open_ticket'), proposal: ProposedCaseSchema }),
  z.object({
    kind: z.literal('open_subticket'),
    ticketId: z.string(),
    subticket: SubticketDraftSchema,
  }),
  z.object({
    kind: z.literal('set_owner'),
    ticketId: z.string(),
    team: TeamIdSchema,
    assignee: z.string().nullable(),
    reason: z.string(),
  }),
  z.object({
    kind: z.literal('set_priority'),
    ticketId: z.string(),
    assessment: PriorityAssessmentSchema,
  }),
  z.object({
    kind: z.literal('propose_action'),
    ticketId: z.string(),
    actionType: ActionTypeSchema,
    amountEur: z.number().nonnegative().nullable(),
    params: ActionParamsSchema,
    reason: z.string(),
  }),
  /** A guest message from a template (never free text: templates keep guest views leak-free). */
  z.object({
    kind: z.literal('guest_message'),
    ticketId: z.string(),
    reservationId: ReservationIdSchema,
    templateKey: z.string(),
    language: z.string(),
  }),
]);
export type ProposalStep = z.infer<typeof ProposalStepSchema>;

export const ProposalTriggerSchema = z.object({
  kind: z.enum(['intent', 'guest_case', 'external_event', 'occupancy_change', 'detector', 'tick']),
  /** intentId, extractionId, eventId, … */
  ref: z.string(),
});
export type ProposalTrigger = z.infer<typeof ProposalTriggerSchema>;

export const ProposalAlternativeSchema = z.object({
  id: z.string(),
  label: z.string(),
  steps: z.array(ProposalStepSchema).min(1),
});

/** What the agent suggests for one trigger, with reasons and sources. */
export const ProposalSchema = z.object({
  id: z.string(),
  createdAt: IsoSchema,
  /** "rules@1" for the rule planner; "llm:<model>" for an LLM planner. */
  plannerId: z.string(),
  trigger: ProposalTriggerSchema,
  /** Existing ticket this is about; null when the proposal opens a new ticket. */
  ticketId: z.string().nullable(),
  title: z.string().max(200),
  summary: z.string().max(500),
  steps: z.array(ProposalStepSchema).min(1),
  alternatives: z.array(ProposalAlternativeSchema),
  reasons: z.array(ReasonSchema),
  sources: z.array(SourceRefSchema),
  confidence: z.number().min(0).max(1).nullable(),
  /**
   * Optional plain-language text from the planner (an LLM planner writes it; the rule planner
   * leaves it out and cards use deterministic templates). Never ids, files or config keys.
   */
  headline: z.string().max(140).optional(),
  why: z.string().max(400).optional(),
  /** Plain sentence per option id ("recommended" or an alternative id). */
  optionPlain: z.record(z.string(), z.string().max(200)).optional(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const CardSubjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('proposal'), proposalId: z.string() }),
  z.object({ kind: z.literal('action'), actionId: z.string() }),
]);
export type CardSubject = z.infer<typeof CardSubjectSchema>;

export const CardOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  tier: TierSchema,
  steps: z.array(ProposalStepSchema),
  consequences: z.array(z.string()),
});
export type CardOption = z.infer<typeof CardOptionSchema>;

/** A readable label for what a card rests on (no ids, files or config keys). */
export const BasedOnSchema = z.object({
  kind: z.enum(['unit', 'reservation', 'conversation', 'rule', 'job', 'knowledge', 'occupancy', 'other']),
  label: z.string(),
});
export type BasedOn = z.infer<typeof BasedOnSchema>;

/** Who wrote the suggestion: the Gemini planner (ai) or the deterministic rule planner. */
export const SuggestedBySchema = z.object({
  kind: z.enum(['ai', 'rules']),
  model: z.string().optional(),
});
export type SuggestedBy = z.infer<typeof SuggestedBySchema>;

export const OptionLabelSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** One human sentence for this option. */
  plain: z.string(),
});
export type OptionLabel = z.infer<typeof OptionLabelSchema>;

/** Read model for humans: everything needed to "read and confirm" in one look. */
export const DecisionCardSchema = z.object({
  id: z.string(),
  subject: CardSubjectSchema,
  ticketId: z.string(),
  buildingId: z.string().nullable(),
  title: z.string(),
  /** At most two lines. */
  summary: z.string(),
  recommended: CardOptionSchema,
  alternatives: z.array(CardOptionSchema),
  reasons: z.array(ReasonSchema),
  consequences: z.array(z.string()),
  deadline: IsoSchema.nullable(),
  requiredApprover: ApproverSchema,
  priority: PrioritySchema,
  createdAt: IsoSchema,
  /** Plain-language fields (docs/product/AGENTIC_UX.md). Optional for older clients. */
  headline: z.string().optional(),
  why: z.string().optional(),
  basedOn: z.array(BasedOnSchema).optional(),
  suggestedBy: SuggestedBySchema.optional(),
  /** Recommended first, then the alternatives. */
  optionLabels: z.array(OptionLabelSchema).optional(),
});
export type DecisionCard = z.infer<typeof DecisionCardSchema>;

const JsonScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const DecisionOutcomeSchema = z.enum(['confirm', 'choose_alternative', 'edit', 'reject']);
export type DecisionOutcome = z.infer<typeof DecisionOutcomeSchema>;

/** A human decision on a card. Decisions are events (DecisionRecorded). */
export const DecisionSchema = z.object({
  id: z.string(),
  cardId: z.string(),
  ticketId: z.string(),
  subject: CardSubjectSchema,
  outcome: DecisionOutcomeSchema,
  /** For choose_alternative: which option. */
  optionId: z.string().nullable(),
  /** For edit: what changed (e.g. path "steps.0.amountEur", from 121, to 100). */
  edits: z.array(z.object({ path: z.string(), from: JsonScalarSchema, to: JsonScalarSchema })),
  reason: z.string().max(1000).nullable(),
  /** The action type decided on, for autonomy stats (null when not about an action). */
  actionType: ActionTypeSchema.nullable(),
  /** Normalised correction key for rule suggestions, e.g. "amount", "owner", "priority". */
  correction: z.string().nullable(),
  decidedBy: z.string(),
  decidedAt: IsoSchema,
});
export type Decision = z.infer<typeof DecisionSchema>;

/** What a client sends to POST /decisions (the server fills id, decidedBy, decidedAt). */
export const DecisionInputSchema = DecisionSchema.omit({
  id: true,
  decidedBy: true,
  decidedAt: true,
});
export type DecisionInput = z.infer<typeof DecisionInputSchema>;
