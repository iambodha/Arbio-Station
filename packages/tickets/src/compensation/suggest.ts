import type { CoreConfig } from '../config/index.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { GuestFacts } from '../domain/case.js';

export interface CompensationSuggestion {
  readonly amountEur: number;
  readonly basis: string;
}

/**
 * HOW_WE_WORK rules: compensation depends on how bad the problem was and how long it lasted.
 * A threat of a bad review does not change the amount, and neither does what the guest asks
 * for: `reviewThreat` and `demandedCompensation` are deliberately never read here.
 */
export const suggestCompensation = (
  facts: Pick<GuestFacts, 'impact'> | null,
  reservation: Pick<ReservationRecord, 'pricing'>,
  config: CoreConfig,
): CompensationSuggestion | null => {
  const impact = facts?.impact;
  if (!impact || impact.nightsAffected <= 0) return null;
  const share = config.compensationShare[impact.severity];
  const amountEur = Math.round(impact.nightsAffected * reservation.pricing.nightlyRate * share);
  return {
    amountEur,
    basis: `${impact.nightsAffected} night(s) × ${reservation.pricing.nightlyRate} EUR nightly rate × ${Math.round(
      share * 100,
    )}% (${impact.severity})`,
  };
};
