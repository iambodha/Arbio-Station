import { z } from 'zod';
import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import { type Proposal, ProposalSchema } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { GuestCaseInput } from '../domain/guest-case.js';
import type { ExternalEventInput, Intent } from '../domain/intent.js';
import type { OccupancyChange } from '../domain/priority.js';
import type { Job } from '../jobs/job.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';

/**
 * Planner port. FROZEN after step 0 (lane B implements createRulePlanner in rule-planner.ts).
 *
 * A planner turns one trigger into proposals. It never executes anything: proposals become
 * decision cards, humans decide, and the core enforces tiers, approvers and consent.
 */
export type PlannerTrigger =
  | { readonly kind: 'intent'; readonly intent: Intent }
  | { readonly kind: 'guest_case'; readonly guestCase: GuestCaseInput; readonly ticketId: string }
  | { readonly kind: 'external_event'; readonly event: ExternalEventInput }
  | { readonly kind: 'occupancy_change'; readonly change: OccupancyChange }
  | { readonly kind: 'detector_sweep' };

export interface PlannerInput {
  readonly trigger: PlannerTrigger;
  /** Current tickets (all streams), as the planner's view of the world. */
  readonly tickets: readonly Case[];
  readonly data: ArbioDataSource;
  readonly jobs: readonly Job[];
  readonly config: CoreConfig;
  readonly now: Date;
  readonly ids: IdGenerator;
}

export interface Planner {
  /** "rules@1", or "llm:<model>" for an LLM planner. */
  readonly id: string;
  plan(input: PlannerInput): Promise<readonly Proposal[]>;
}

/*
 * LLM_PLANNER_SLOT
 * An LLM-backed planner implements `Planner`. Its raw output is UNTRUSTED input:
 *  - parse it with validatePlannerOutput (below) and drop anything that fails;
 *  - the core then decides tiers, approvers, owner consent and guest scoping exactly as for
 *    any other proposal, so an LLM can never grant itself more than a rule planner could;
 *  - never put access codes, key box codes, wifi passwords or personal data (names, emails,
 *    phones) into the prompt context: pass resource ids and the guest-safe facts only.
 */

/** Validates untrusted planner output (e.g. from an LLM) against the proposal contract. */
export const validatePlannerOutput = (raw: unknown): Result<readonly Proposal[], DomainError> => {
  const parsed = z.array(ProposalSchema).safeParse(raw);
  if (!parsed.success) {
    return err(
      domainError(
        'VALIDATION_FAILED',
        parsed.error.issues
          .slice(0, 5)
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
      ),
    );
  }
  return ok(parsed.data);
};
