import { z } from 'zod';
import { ActorRefSchema } from './actor.js';
import { EvidenceIdSchema, TeamIdSchema } from './ids.js';
import { UtcTimestampSchema } from './primitives.js';
import { component } from './registry.js';

/**
 * Why work goes to a human (A-020, P-004). Every handoff / needs_human carries exactly one
 * machine-readable reason; routing (team, SLA) per reason is policy (owned by the policy engine).
 */
export const ESCALATION_REASONS = [
  'low_confidence',
  'policy',
  'security',
  'safety',
  'repeated_failure',
  'conflicting_evidence',
  'guest_request',
  'provider_outage',
  'budget_exhausted',
] as const;

export const EscalationReasonSchema = component(
  'EscalationReason',
  z.enum(ESCALATION_REASONS),
  [
    'Machine-readable handoff reason (A-020):',
    'low_confidence = planner confidence below policy threshold;',
    'policy = policy requires a human (approval, human_only/forbidden tier);',
    'security = identity/access/fraud concern;',
    'safety = risk to people or property (gas, fire, water ingress, vulnerable guest);',
    'repeated_failure = the same step failed beyond its retry budget;',
    'conflicting_evidence = sources disagree (A-025);',
    'guest_request = the guest asked for a person;',
    'provider_outage = a required adapter is degraded/unavailable;',
    'budget_exhausted = the agent run hit its model/tool/cost/time budget (A-026).',
  ].join(' '),
);
export type EscalationReason = z.infer<typeof EscalationReasonSchema>;

export const EscalationSchema = component(
  'Escalation',
  z.object({
    reason: EscalationReasonSchema,
    detail: z.string().min(1).max(2000).describe('What the human needs to know or decide.'),
    raisedBy: ActorRefSchema,
    raisedAt: UtcTimestampSchema,
    routeToTeam: TeamIdSchema.nullable().describe('Resolved by policy from the reason.'),
    evidenceIds: z.array(EvidenceIdSchema),
  }),
  'A recorded escalation / needs-human reason.',
);
export type Escalation = z.infer<typeof EscalationSchema>;
