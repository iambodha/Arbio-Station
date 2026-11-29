import { regionTeamOf } from '../core/queries.js';
import { detectCleanerDayOff } from '../detectors/cleaner-day-off.js';
import { detectCleaningConflicts } from '../detectors/cleaning-conflict.js';
import { detectDoubleBookings } from '../detectors/double-booking.js';
import { detectLowLockBatteries } from '../detectors/lock-battery.js';
import { detectOutOfOrderEquipment } from '../detectors/out-of-order.js';
import type { Proposal, ProposalStep, ProposalTrigger } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import { PRIORITY_RANK } from '../domain/enums.js';
import type { ProposedCase } from '../domain/commands.js';
import type { GuestCaseInput } from '../domain/guest-case.js';
import type { ExternalEventInput, Intent, IntentKind } from '../domain/intent.js';
import type { OccupancyChange } from '../domain/priority.js';
import { isTerminal } from '../domain/status.js';
import { assessPriority } from '../priority/assess.js';
import { buildingsWithOpenIncidents, unitsTouchedBy } from '../priority/occupancy.js';
import { isRepair } from '../priority/repair.js';
import { reason, source } from '../priority/text.js';
import { mapIntent, rootTicketOf } from './intents.js';
import { type Planner, type PlannerInput, validatePlannerOutput } from './planner.js';
import { buildProposal, guestMessage, RULE_PLANNER_ID } from './proposal-kit.js';
import { escalationProposal, relocationProposal } from './repair-proposals.js';

/**
 * Deterministic rule-based planner ("rules@1"), built on the existing core: detectors,
 * assessPriority, chooseTonightOption, suggestCompensation and mapIntent. It only proposes;
 * humans decide on decision cards and the core enforces tiers, approvers and consent.
 *
 * LLM_PLANNER_SLOT: an LLM planner implements the same `Planner` port (id "llm:<model>"),
 * receives the same PlannerInput minus personal data and codes (resource ids and guest-safe
 * facts only) and is wrapped with guardPlanner (guard.ts), which validates every proposal
 * like untrusted input (contract, known tickets, own reservations, templates only) and
 * redacts free text. Its proposals then go through exactly the same cards and core rules,
 * so an LLM can never do more than this rule planner could. Rule and LLM planners can run
 * side by side; plannerId tells the learning loop which one was right.
 */

const pending = (ticket: Case, test: (step: ProposalStep) => boolean): boolean =>
  ticket.proposals.some(
    (p) =>
      !ticket.decisions.some(
        (d) => d.subject.kind === 'proposal' && d.subject.proposalId === p.id,
      ) && p.steps.some(test),
  );

const hasAction = (ticket: Case, type: string) =>
  ticket.actions.some((a) => a.type === type && (a.state === 'proposed' || a.state === 'approved'));

const hasRepairWork = (ticket: Case) =>
  ticket.subtickets.some(
    (s) =>
      (s.kind === 'organise_technician' || s.kind === 'repair') &&
      (s.status === 'open' || s.status === 'in_progress' || s.status === 'blocked'),
  );

/** Building-aware repair proposal for one ticket: move (free unit) or repair now (none). */
const repairPlan = (
  ticket: Case,
  input: PlannerInput,
  trigger: ProposalTrigger,
): Proposal | null => {
  if (!isRepair(ticket, input.config)) return null;
  const avoid = buildingsWithOpenIncidents(input.tickets);
  const assessment = assessPriority(ticket, input.data, input.now, {
    jobs: input.jobs,
    config: input.config,
    avoidBuildingIds: avoid,
  });
  const base = {
    ticket,
    assessment,
    data: input.data,
    now: input.now,
    ids: input.ids,
    config: input.config,
    trigger,
    avoidBuildingIds: avoid,
  };
  if (assessment.relocation) {
    const movePending =
      hasAction(ticket, 'relocate_guest') ||
      pending(ticket, (s) => s.kind === 'propose_action' && s.actionType === 'relocate_guest');
    return movePending ? null : relocationProposal(base);
  }
  if (
    hasRepairWork(ticket) ||
    pending(
      ticket,
      (s) => s.kind === 'open_subticket' && s.subticket.kind === 'organise_technician',
    )
  ) {
    return null;
  }
  const escalation = escalationProposal(base);
  if (escalation) return escalation;
  if (assessment.priority === ticket.priority) return null;
  return buildProposal(
    {
      trigger,
      ticketId: ticket.id,
      title: `${
        PRIORITY_RANK[assessment.priority] > PRIORITY_RANK[ticket.priority] ? 'Raise' : 'Lower'
      } the priority to ${assessment.priority}`,
      summary: assessment.reasons[0]?.text ?? 'Building occupancy changed.',
      steps: [{ kind: 'set_priority', ticketId: ticket.id, assessment }],
      reasons: assessment.reasons,
    },
    input,
  );
};

const REQUEST_INTENT: Readonly<
  Partial<Record<GuestCaseInput['guestRequests'][number]['kind'], IntentKind>>
> = {
  hotel: 'guest_requests_hotel',
  relocation: 'guest_requests_relocation',
  compensation: 'guest_requests_compensation',
  refund: 'guest_requests_compensation',
  late_checkout: 'guest_requests_late_checkout',
  early_checkin: 'guest_requests_early_checkin',
  extension: 'guest_requests_extension',
};

const actionTypesOf = (p: Proposal) =>
  p.steps.flatMap((s) => (s.kind === 'propose_action' ? [s.actionType] : []));

const planGuestCase = (
  guestCase: GuestCaseInput,
  ticketId: string,
  input: PlannerInput,
): Proposal[] => {
  const ticket = rootTicketOf(input.tickets, ticketId);
  if (!ticket || isTerminal(ticket.status)) return [];
  const trigger: ProposalTrigger = { kind: 'guest_case', ref: guestCase.extractionId };
  const out: Proposal[] = [];
  const repair = repairPlan(ticket, input, trigger);
  if (repair) out.push(repair);
  const seen = new Set(out.flatMap(actionTypesOf));
  const kinds = [...new Set(guestCase.guestRequests.map((r) => REQUEST_INTENT[r.kind]))];
  for (const kind of kinds) {
    if (!kind) continue;
    const request = guestCase.guestRequests.find((r) => REQUEST_INTENT[r.kind] === kind);
    const intent: Intent = {
      schemaVersion: 1,
      intentId: `${guestCase.extractionId}:${kind}`,
      kind,
      channel: 'chat',
      botId: 'extraction',
      reservationId: guestCase.reservationId,
      ticketId: ticket.id,
      occurredAt: guestCase.reportedAt,
      details: {
        ...(request?.requestedTime ? { requestedTime: request.requestedTime } : {}),
        ...(request?.requestedDate ? { requestedDate: request.requestedDate } : {}),
      },
      confidence: guestCase.confidence,
    };
    const mapped = mapIntent(intent, input, {
      trigger,
      origin: reason(
        'guest_request',
        `The guest asked for it (${kind.replace('guest_requests_', '').replaceAll('_', ' ')}).`,
        [source('event', guestCase.extractionId, 'extracted guest request')],
      ),
    });
    if (!mapped.ok) continue;
    // A move is a move: never propose relocation twice (repair plan and request).
    const types = actionTypesOf(mapped.value);
    if (
      types.some(
        (t) =>
          (t === 'relocate_guest' || t === 'book_hotel') &&
          (seen.has('relocate_guest') || seen.has('book_hotel')),
      )
    )
      continue;
    for (const t of types) seen.add(t);
    out.push(mapped.value);
  }
  const reporter = ticket.affectedReservations.find((r) => r.relation === 'reporter');
  if (out.length === 0 && reporter && ticket.guestNotices.length === 0) {
    out.push(
      buildProposal(
        {
          trigger,
          ticketId: ticket.id,
          title: 'Answer the guest',
          summary: 'Send the first answer now; the response time runs from the first message.',
          steps: [guestMessage(ticket.id, reporter.reservationId, 'received', input.data)],
          reasons: [
            reason(
              'first_response',
              "The first-response SLA runs from the guest's first message.",
              [source('config', 'sla', ticket.priority)],
            ),
          ],
        },
        input,
      ),
    );
  }
  return out;
};

const planOccupancy = (change: OccupancyChange, input: PlannerInput): Proposal[] => {
  const units = unitsTouchedBy(change, input.data);
  const buildings = new Set(units.map((u) => input.data.buildingIdOf(u)));
  const properties = new Set(units.map((u) => input.data.propertyIdOf(u)));
  const trigger: ProposalTrigger = { kind: 'occupancy_change', ref: change.source.id };
  return [...input.tickets]
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter(
      (t) =>
        !isTerminal(t.status) &&
        ((t.refs.buildingId !== null && buildings.has(t.refs.buildingId)) ||
          (t.refs.propertyId !== null && properties.has(t.refs.propertyId))),
    )
    .map((t) => repairPlan(t, input, trigger))
    .filter((p): p is Proposal => p !== null);
};

const planExternal = (event: ExternalEventInput, input: PlannerInput): Proposal[] => {
  if (event.kind === 'new_booking' && event.reservation) {
    return planOccupancy(
      {
        kind: 'new_booking',
        at: event.occurredAt,
        source: source('event', event.eventId, 'new booking'),
        reservation: event.reservation,
      },
      input,
    );
  }
  if (event.kind === 'cancellation' && event.reservationId) {
    return planOccupancy(
      {
        kind: 'cancellation',
        at: event.occurredAt,
        source: source('event', event.eventId, 'cancellation'),
        reservationId: event.reservationId,
      },
      input,
    );
  }
  const ticket = event.ticketId ? rootTicketOf(input.tickets, event.ticketId) : undefined;
  if (!ticket || isTerminal(ticket.status) || !event.outcome) return [];
  const trigger: ProposalTrigger = { kind: 'external_event', ref: event.eventId };
  const evidence = source(
    'event',
    event.eventId,
    `${event.kind}${event.party ? ` from ${event.party.kind}` : ''}`,
  );
  const guest = ticket.affectedReservations.find(
    (r) => r.relation === 'reporter' || r.relation === 'in_stay',
  );
  const make = (title: string, summary: string, steps: ProposalStep[], why: string) =>
    steps.length === 0
      ? []
      : [
          buildProposal(
            {
              trigger,
              ticketId: ticket.id,
              title,
              summary,
              steps,
              reasons: [reason(event.outcome?.kind ?? 'external', why, [evidence])],
            },
            input,
          ),
        ];
  const o = event.outcome;
  switch (o.kind) {
    case 'fixed':
      return make(
        'Ask the guest to confirm the fix',
        'The partner reports it is fixed. A finished job is not proof: the guest confirms.',
        guest ? [guestMessage(ticket.id, guest.reservationId, 'fixedConfirm', input.data)] : [],
        'A finished job only reports a fix; the guest or staff confirms it (HOW_WE_WORK §7).',
      );
    case 'visit_options':
    case 'quote': {
      const option = o.kind === 'visit_options' ? o.options[0] : undefined;
      const amount = o.kind === 'quote' ? o.amountEur : (option?.estimatedCostEur ?? null);
      if (amount === null) {
        return make(
          'Get a price for the visit',
          'The technician offered a visit without a price: the owner budget cannot be checked yet.',
          [
            {
              kind: 'open_subticket',
              ticketId: ticket.id,
              subticket: {
                kind: 'organise_technician',
                owningTeam: regionTeamOf(ticket, input.data),
                description: 'Ask the technician for an estimate before booking (owner budget).',
              },
            },
          ],
          'Repairs above the owner budget need written consent: an amount is needed first.',
        );
      }
      return make(
        `Book the technician (${amount} EUR)`,
        `Technician ${o.kind === 'quote' ? 'quote' : 'visit option'}: ${amount} EUR. The core checks the owner budget.`,
        [
          {
            kind: 'propose_action',
            ticketId: ticket.id,
            actionType: 'book_technician',
            amountEur: amount,
            params: option ? { visitAt: option.at } : {},
            reason: `Technician ${o.kind === 'quote' ? 'quote' : 'visit option'}, ${amount} EUR (HOW_WE_WORK §7.3).`,
          },
        ],
        'Property Management decides within budget; over budget needs the owner (HOW_WE_WORK §7.3, §7.5).',
      );
    }
    case 'needs_part':
      return make(
        'Tell the guest about the spare part',
        'The repair waits for a spare part; tell the guest honestly.',
        guest ? [guestMessage(ticket.id, guest.reservationId, 'working', input.data)] : [],
        'Never ask a guest to wait without telling them until when (HOW_WE_WORK §9).',
      );
    case 'no_fix_possible': {
      const plan = repairPlan(ticket, { ...input }, trigger);
      return plan ? [plan] : [];
    }
    case 'no_answer':
      return event.party?.kind === 'building_management'
        ? make(
            'Call the building management again',
            'No answer: call again and log it.',
            [
              {
                kind: 'open_subticket',
                ticketId: ticket.id,
                subticket: {
                  kind: 'call_building_management_again',
                  owningTeam: 'guest_comm_de_at',
                  description:
                    'No answer from the building management: call again (HOW_WE_WORK §11.5).',
                },
              },
            ],
            'No answer or no plan within 15 minutes: call again (HOW_WE_WORK §11.5).',
          )
        : [];
    case 'plan':
    case 'info':
      return [];
  }
};

const detectorProposal = (pc: ProposedCase, input: PlannerInput): Proposal =>
  buildProposal(
    {
      trigger: { kind: 'detector', ref: pc.dedupeKey },
      ticketId: null,
      title: pc.title,
      summary: `${pc.detector.replaceAll('_', ' ')}: open a ${pc.priority} ticket for ${pc.owningTeam}${
        pc.subtickets.length > 0 ? ` with ${pc.subtickets.length} subticket(s)` : ''
      }.`,
      steps: [{ kind: 'open_ticket', proposal: pc }],
      reasons: [
        reason(
          `detector_${pc.detector}`,
          `Found ahead of time by the ${pc.detector.replaceAll('_', ' ')} detector.`,
          [source('event', pc.dedupeKey, pc.detector)],
        ),
      ],
    },
    input,
  );

const planSweep = (input: PlannerInput): Proposal[] => {
  const { data, jobs, now, config, tickets } = input;
  const known = new Set(
    tickets.map((t) => t.origin.dedupeKey).filter((k): k is string => k !== null),
  );
  const found = [
    ...detectDoubleBookings(data, now, config),
    ...detectLowLockBatteries(data, now, config),
    ...detectOutOfOrderEquipment({ data, jobs, now, config }),
    ...detectCleaningConflicts({
      data,
      jobs,
      changes: tickets.flatMap((t) => t.reservationChanges),
      now,
      config,
    }),
    ...detectCleanerDayOff({ data, jobs, now, config }),
  ];
  const fresh = new Map<string, ProposedCase>();
  for (const pc of found) {
    if (!known.has(pc.dedupeKey) && !fresh.has(pc.dedupeKey)) fresh.set(pc.dedupeKey, pc);
  }
  const opened = [...fresh.values()].map((pc) => detectorProposal(pc, input));
  const repairs = [...tickets]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((t) => repairPlan(t, input, { kind: 'tick', ref: `sweep:${now.toISOString()}` }))
    .filter((p): p is Proposal => p !== null);
  return [...opened, ...repairs];
};

const planAll = (input: PlannerInput): readonly Proposal[] => {
  const t = input.trigger;
  switch (t.kind) {
    case 'intent': {
      const mapped = mapIntent(t.intent, input);
      return mapped.ok ? [mapped.value] : [];
    }
    case 'guest_case':
      return planGuestCase(t.guestCase, t.ticketId, input);
    case 'external_event':
      return planExternal(t.event, input);
    case 'occupancy_change':
      return planOccupancy(t.change, input);
    case 'detector_sweep':
      return planSweep(input);
  }
};

export const createRulePlanner = (): Planner => ({
  id: RULE_PLANNER_ID,
  plan: async (input) => {
    const proposals = planAll(input);
    // Same contract check as for an LLM: the rule planner gets no special trust.
    const valid = validatePlannerOutput(proposals);
    return valid.ok ? valid.value : [];
  },
});
