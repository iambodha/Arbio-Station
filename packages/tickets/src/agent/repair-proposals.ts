import type { CoreConfig } from '../config/index.js';
import { regionTeamOf } from '../core/queries.js';
import type { ArbioDataSource } from '../data/source.js';
import type { Proposal, ProposalStep, ProposalTrigger } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { PriorityAssessment } from '../domain/priority.js';
import { affectedStays } from '../priority/assess.js';
import { formatLocal, reason, source } from '../priority/text.js';
import { chooseTonightOption } from '../relocation/replacement.js';
import type { IdGenerator } from '../shared/ids.js';
import { buildProposal, guestMessage } from './proposal-kit.js';

export interface RepairProposalInput {
  readonly ticket: Case;
  readonly assessment: PriorityAssessment;
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly ids: IdGenerator;
  readonly config: CoreConfig;
  readonly trigger: ProposalTrigger;
  readonly avoidBuildingIds?: readonly string[];
}

/** The guest a move would be for: the guest in the flat, else the next arrival. */
export const relocationSubject = (
  ticket: Case,
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): string | null => {
  const unitId = ticket.refs.unitIds[0];
  if (!unitId) return null;
  const stays = affectedStays(data, unitId, now, config);
  return (stays.inFlat ?? stays.arriving)?.reservation.resourceId ?? null;
};

const repairSubticket = (
  ticket: Case,
  data: ArbioDataSource,
  priority: 'urgent' | 'high' | 'medium' | 'low',
  description: string,
): ProposalStep => ({
  kind: 'open_subticket',
  ticketId: ticket.id,
  subticket: {
    kind: 'organise_technician',
    owningTeam: regionTeamOf(ticket, data),
    description,
    priority,
  },
});

const unitNameOf = (ticket: Case, data: ArbioDataSource): string => {
  const unitId = ticket.refs.unitIds[0];
  return (unitId ? data.unit(unitId)?.profile.name : undefined) ?? 'the flat';
};

/**
 * A suitable free unit: move the guest (one tap for Guest Communication), the repair waits.
 * HOW_WE_WORK §10.4–10.5: hold the unit first, then one option, any downgrade said clearly.
 */
export const relocationProposal = (input: RepairProposalInput): Proposal | null => {
  const { ticket, assessment, data, now, ids, config, trigger } = input;
  const candidate = assessment.relocation;
  const reservationId = relocationSubject(ticket, data, now, config);
  const tz = data.resolveUnit(candidate?.unitId ?? '')?.timeZone ?? 'Europe/Berlin';
  if (!candidate || !reservationId) return null;
  const from = formatLocal(new Date(candidate.from), tz);
  const steps: ProposalStep[] = [];
  if (assessment.priority !== ticket.priority) {
    steps.push({ kind: 'set_priority', ticketId: ticket.id, assessment });
  }
  steps.push(
    {
      kind: 'propose_action',
      ticketId: ticket.id,
      actionType: 'relocate_guest',
      amountEur: null,
      params: {
        reservationId,
        toUnitId: candidate.unitId,
        from: candidate.from,
        to: candidate.to,
        tier: candidate.tier,
        holdBeforeTelling: true,
        downgrade: candidate.downgrade,
      },
      reason: `Hold ${candidate.name} first, then offer the guest this one option${
        candidate.downgrade
          ? ` and say the downgrade clearly (${candidate.downgradeNote ?? ''})`
          : ''
      } (HOW_WE_WORK §10.4–10.5).`,
    },
    guestMessage(ticket.id, reservationId, 'bookingChange', data),
  );
  return buildProposal(
    {
      trigger,
      ticketId: ticket.id,
      title: `Move the guest to ${candidate.name}; repair ${unitNameOf(ticket, data)} after`,
      summary: `${candidate.name} is free from ${from} until check-out. Hold it, then offer the guest this one option; the repair drops to ${assessment.priority}.`,
      steps,
      alternatives: [
        {
          id: 'repair_in_place',
          label: 'Keep the guest in the flat and repair now',
          steps: [
            repairSubticket(
              ticket,
              data,
              'urgent',
              `Repair the ${ticket.category.replaceAll('_', ' ')} in ${unitNameOf(ticket, data)} while the guest stays (announce the visit, HOW_WE_WORK §7.4).`,
            ),
          ],
        },
      ],
      reasons: assessment.reasons,
      confidence: null,
    },
    { ids, now },
  );
};

/**
 * No free unit in the building or property: the repair escalates. The recommended step is
 * an urgent technician subticket for local Property Management; the alternative is the
 * tonight option (a free Arbio unit anywhere in the city, a hotel only if none).
 */
export const escalationProposal = (input: RepairProposalInput): Proposal | null => {
  const { ticket, assessment, data, now, ids, config, trigger } = input;
  if (
    assessment.relocation ||
    (assessment.priority !== 'urgent' && assessment.priority !== 'high')
  ) {
    return null;
  }
  const reservationId = relocationSubject(ticket, data, now, config);
  const steps: ProposalStep[] = [];
  if (assessment.priority !== ticket.priority) {
    steps.push({ kind: 'set_priority', ticketId: ticket.id, assessment });
  }
  steps.push(
    repairSubticket(
      ticket,
      data,
      assessment.priority,
      `No free unit for a move: repair the ${ticket.category.replaceAll('_', ' ')} in ${unitNameOf(
        ticket,
        data,
      )} as soon as possible.`,
    ),
  );
  if (reservationId) steps.push(guestMessage(ticket.id, reservationId, 'working', data));
  const alternatives: { id: string; label: string; steps: ProposalStep[] }[] = [];
  if (reservationId) {
    const tonight = chooseTonightOption(data, reservationId, now, input.avoidBuildingIds ?? []);
    alternatives.push({
      id: tonight.actionType === 'relocate_guest' ? 'move_in_city' : 'book_hotel',
      label:
        tonight.actionType === 'relocate_guest'
          ? 'Move the guest to a free unit elsewhere in the city'
          : 'Book a hotel (no Arbio unit is free)',
      steps: [
        {
          kind: 'propose_action',
          ticketId: ticket.id,
          actionType: tonight.actionType,
          amountEur: null,
          params:
            tonight.actionType === 'relocate_guest'
              ? { reservationId, toUnitId: tonight.unitId, holdBeforeTelling: true }
              : { reservationId, nights: 1 },
          reason: tonight.reason,
        },
      ],
    });
  }
  return buildProposal(
    {
      trigger,
      ticketId: ticket.id,
      title: `Repair ${unitNameOf(ticket, data)} now: no free unit for a move`,
      summary: `No suitable free unit in the same building or property. The repair is ${assessment.priority}.`,
      steps,
      alternatives,
      reasons: [
        ...assessment.reasons,
        reason(
          'repair_first',
          'Fix first: Property Management organises the technician (HOW_WE_WORK §7.3).',
          [source('HOW_WE_WORK.md', '§7.3', null)],
        ),
      ],
      confidence: null,
    },
    { ids, now },
  );
};
