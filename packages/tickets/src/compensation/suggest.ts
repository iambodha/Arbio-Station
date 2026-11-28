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

export interface CompensationDetail extends CompensationSuggestion {
  readonly nights: number;
  readonly nightlyRate: number;
  readonly severity: 'minor' | 'major' | 'severe';
  readonly share: number;
}

/**
 * suggestCompensation plus the inputs it used, so a proposal can carry them as action params
 * (nights, nightlyRate, severity) and a human edit of the amount can be read as a new share.
 * Same rule: reviewThreat and demandedCompensation are never read.
 */
export const compensationSuggestion = (
  facts: Pick<GuestFacts, 'impact'> | null,
  reservation: Pick<ReservationRecord, 'pricing'>,
  config: CoreConfig,
): CompensationDetail | null => {
  const base = suggestCompensation(facts, reservation, config);
  const impact = facts?.impact;
  if (!base || !impact) return null;
  return {
    ...base,
    nights: impact.nightsAffected,
    nightlyRate: reservation.pricing.nightlyRate,
    severity: impact.severity,
    share: config.compensationShare[impact.severity],
  };
};
