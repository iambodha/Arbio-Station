import { z } from 'zod';
import { DecisionSchema } from './agent.js';
import { ActorSchema, IsoSchema } from './common.js';
import {
  ActionTypeSchema,
  CategorySchema,
  EventSourceSchema,
  PrioritySchema,
  TeamIdSchema,
  TierSchema,
} from './enums.js';

/**
 * The learning loop, with a human in charge. FROZEN after step 0.
 * Learning lives in its own stream ("policy"). Approved rules become versioned config.
 * Only a person with the lead role may approve rules or promote an action type to safe_auto.
 */

export const POLICY_STREAM_ID = 'policy';

/** A change to config that a lead can approve. */
export const ConfigChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('action_tier'), actionType: ActionTypeSchema, tier: TierSchema }),
  z.object({ kind: z.literal('default_owner'), category: CategorySchema, team: TeamIdSchema }),
  z.object({
    kind: z.literal('priority_floor'),
    category: CategorySchema,
    minimum: PrioritySchema,
  }),
  z.object({
    kind: z.literal('compensation_share'),
    severity: z.enum(['minor', 'major', 'severe']),
    share: z.number().min(0).max(1),
  }),
]);
export type ConfigChange = z.infer<typeof ConfigChangeSchema>;

/** Created when the same kind of correction repeats (threshold in config). */
export const RuleSuggestionSchema = z.object({
  id: z.string(),
  createdAt: IsoSchema,
  pattern: z.object({
    actionType: ActionTypeSchema.nullable(),
    /** Decision.correction, e.g. "amount", "owner", "priority". */
    correction: z.string(),
    /** The value humans keep choosing, as text (e.g. "guest_comm_de_at", "100"). */
    value: z.string().nullable(),
  }),
  occurrences: z.number().int().positive(),
  /** Decision ids that show the pattern. */
  evidence: z.array(z.string()),
  proposedChange: ConfigChangeSchema,
  status: z.enum(['pending', 'approved', 'rejected']),
  decidedBy: z.string().nullable(),
  decidedAt: IsoSchema.nullable(),
  reason: z.string().nullable(),
});
export type RuleSuggestion = z.infer<typeof RuleSuggestionSchema>;

/** Per action type: how often humans accept the agent's proposals unchanged. */
export const AutonomyStatSchema = z.object({
  actionType: ActionTypeSchema,
  proposals: z.number().int().nonnegative(),
  acceptedUnchanged: z.number().int().nonnegative(),
  edited: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  /** acceptedUnchanged / (acceptedUnchanged + edited + rejected); 0 when there are no decisions. */
  acceptanceRate: z.number().min(0).max(1),
  lastDecisionAt: IsoSchema.nullable(),
});
export type AutonomyStat = z.infer<typeof AutonomyStatSchema>;

/** Emitted when acceptance passes the threshold over at least N decisions. */
export const AutonomySuggestionSchema = z.object({
  id: z.string(),
  createdAt: IsoSchema,
  actionType: ActionTypeSchema,
  currentTier: TierSchema,
  acceptanceRate: z.number().min(0).max(1),
  decisions: z.number().int().positive(),
  threshold: z.number().min(0).max(1),
  status: z.enum(['pending', 'promoted', 'dismissed']),
});
export type AutonomySuggestion = z.infer<typeof AutonomySuggestionSchema>;

/** Approved rules are versioned config: version n = default config + changes of versions 1..n. */
export const PolicyVersionSchema = z.object({
  version: z.number().int().positive(),
  createdAt: IsoSchema,
  approvedBy: z.string(),
  changes: z.array(ConfigChangeSchema).min(1),
  reason: z.string(),
  origin: z.object({ kind: z.enum(['rule_suggestion', 'autonomy_promotion']), ref: z.string() }),
});
export type PolicyVersion = z.infer<typeof PolicyVersionSchema>;

const envelope = {
  /** `${streamId}:${seq}` */
  eventId: z.string(),
  streamId: z.string(),
  seq: z.number().int().positive(),
  source: EventSourceSchema,
  actorId: z.string().nullable(),
  sessionId: z.string().nullable(),
  mfaVerified: z.boolean(),
  approvedBy: z.string().nullable(),
  occurredAt: IsoSchema,
  timerKey: z.string().nullable(),
};

const ev = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), payload });

export const LearningEventSchema = z.discriminatedUnion('type', [
  /** A human decision on a card, copied from the ticket stream into the policy stream. */
  ev('DecisionObserved', z.object({ decision: DecisionSchema })),
  ev('RuleSuggested', z.object({ suggestion: RuleSuggestionSchema })),
  ev(
    'RuleSuggestionDecided',
    z.object({
      suggestionId: z.string(),
      approved: z.boolean(),
      reason: z.string().nullable(),
      /** Policy version created when approved. */
      version: z.number().int().positive().nullable(),
    }),
  ),
  ev('AutonomySuggested', z.object({ suggestion: AutonomySuggestionSchema })),
  ev('AutonomySuggestionDismissed', z.object({ suggestionId: z.string(), reason: z.string() })),
  ev(
    'ActionTypePromoted',
    z.object({
      actionType: ActionTypeSchema,
      fromTier: TierSchema,
      toTier: z.literal('safe_auto'),
      version: z.number().int().positive(),
      reason: z.string(),
    }),
  ),
  ev('PolicyVersionPublished', z.object({ policy: PolicyVersionSchema })),
  /** Every learning policy decision, including denials (e.g. a non-lead tries to promote). */
  ev(
    'LearningPolicyEvaluated',
    z.object({ command: z.string(), allowed: z.boolean(), rule: z.string(), reason: z.string() }),
  ),
]);
export type LearningEvent = z.infer<typeof LearningEventSchema>;
export type LearningEventType = LearningEvent['type'];

const lbase = { actor: ActorSchema };
const lcmd = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ ...lbase, type: z.literal(type), ...shape });

export const LearningCommandSchema = z.discriminatedUnion('type', [
  lcmd('ObserveDecision', { decision: DecisionSchema }),
  lcmd('ApproveRuleSuggestion', { suggestionId: z.string(), reason: z.string().optional() }),
  lcmd('RejectRuleSuggestion', { suggestionId: z.string(), reason: z.string().min(1) }),
  lcmd('PromoteActionType', { actionType: ActionTypeSchema, reason: z.string().min(1) }),
  lcmd('DismissAutonomySuggestion', { suggestionId: z.string(), reason: z.string().min(1) }),
]);
export type LearningCommand = z.infer<typeof LearningCommandSchema>;
export type LearningCommandInput = z.input<typeof LearningCommandSchema>;

/** State of the policy stream, rebuilt by evolveLearning. */
export const LearningStateSchema = z.object({
  version: z.number().int().nonnegative(),
  decisions: z.array(DecisionSchema),
  suggestions: z.array(RuleSuggestionSchema),
  autonomySuggestions: z.array(AutonomySuggestionSchema),
  stats: z.array(AutonomyStatSchema),
  policyVersions: z.array(PolicyVersionSchema),
  /** Action types promoted to safe_auto by a lead. */
  promoted: z.array(ActionTypeSchema),
});
export type LearningState = z.infer<typeof LearningStateSchema>;
