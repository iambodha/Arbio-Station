import { compensationSuggestion } from '../compensation/suggest.js';
import type { CoreConfig } from '../config/index.js';
import { REQUEST_RULES } from '../config/requests.js';
import { insideBookingWindow } from '../core/booking-window.js';
import { applyPriorityFloors, regionTeamOf } from '../core/queries.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import { findBackupCodeConflict } from '../detectors/lock-battery.js';
import type { Proposal, ProposalStep, ProposalTrigger } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Command, ProposedCase } from '../domain/commands.js';
import { type ActionType, type Category, GUEST_OWNER_TEAM } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { type Intent, type IntentKind, IntentSchema, type RequestItem } from '../domain/intent.js';
import type { Reason, SourceRef } from '../domain/priority.js';
import type { RequestCheck } from '../domain/request.js';
import { isTerminal } from '../domain/status.js';
import { assessArrivalReadiness, assessLateCheckout } from '../jobs/cleaning-rules.js';
import { buildingsWithOpenIncidents } from '../priority/occupancy.js';
import { formatLocal, formatLocalDate, reason, source } from '../priority/text.js';
import { chooseTonightOption } from '../relocation/replacement.js';
import { findRelocationOptions } from '../relocation/window.js';
import { err, ok, type Result } from '../shared/result.js';
import { addDays, fromLocal, toLocal } from '../shared/time.js';
import type { PlannerInput } from './planner.js';
import { buildProposal, guestMessage, NEW_TICKET_REF } from './proposal-kit.js';
import { guestNamesOf, redactText } from './redact.js';

/**
 * Bots send intents, never actions: the core maps an intent to proposal steps. Tiers and
 * approvers are resolved by the core policy when a step becomes a ProposeAction command.
 * The guest's own words (details.text) are never copied into proposals: they may contain
 * personal data and are untrusted. Codes are never part of a proposal.
 */

const LABEL: Readonly<Record<IntentKind, string>> = {
  guest_reports_problem: 'Guest reports a problem',
  guest_requests_hotel: 'Guest asks for a hotel',
  guest_requests_relocation: 'Guest asks to move to another flat',
  guest_requests_compensation: 'Guest asks for compensation',
  guest_requests_late_checkout: 'Guest asks for a late check-out',
  guest_requests_early_checkin: 'Guest asks for an early check-in',
  guest_requests_extension: 'Guest asks to stay longer',
  guest_requests_item: 'Guest asks for something for the flat',
  guest_requests_parking: 'Guest asks for a parking space',
  guest_requests_cleaning: 'Guest asks for an extra cleaning',
  guest_reports_fixed: 'Guest says it works again',
  guest_reports_still_broken: 'Guest says it is still broken',
  guest_confirms_move: 'Guest agrees to move',
  guest_declines_move: 'Guest does not want to move',
  guest_needs_backup_access: 'Guest cannot get in',
  guest_asks_question: 'Guest asks a question',
};

const CATEGORY: Readonly<Record<IntentKind, Category>> = {
  guest_reports_problem: 'other',
  guest_requests_hotel: 'relocation',
  guest_requests_relocation: 'relocation',
  guest_requests_compensation: 'compensation',
  guest_requests_late_checkout: 'stay_change',
  guest_requests_early_checkin: 'stay_change',
  guest_requests_extension: 'stay_change',
  guest_requests_item: 'item_request',
  guest_requests_parking: 'parking',
  guest_requests_cleaning: 'cleaning',
  guest_reports_fixed: 'other',
  guest_reports_still_broken: 'other',
  guest_confirms_move: 'relocation',
  guest_declines_move: 'relocation',
  guest_needs_backup_access: 'access',
  guest_asks_question: 'other',
};

/** These only make sense on a ticket that already exists. */
const NEEDS_TICKET: readonly IntentKind[] = [
  'guest_reports_fixed',
  'guest_reports_still_broken',
  'guest_confirms_move',
  'guest_declines_move',
];

const RESERVATION_SCOPED: readonly Category[] = [
  'relocation',
  'compensation',
  'stay_change',
  'parking',
  'item_request',
];

/** Guest requests from the request catalog: each gets its own ticket (one request, one ticket). */
export const GUEST_REQUEST_KINDS: readonly IntentKind[] = [
  'guest_requests_late_checkout',
  'guest_requests_early_checkin',
  'guest_requests_extension',
  'guest_requests_item',
  'guest_requests_parking',
  'guest_requests_cleaning',
];

/** Detector name of request tickets: planning work, never a repair (priority/repair.ts). */
export const GUEST_REQUEST_DETECTOR = 'guest_request';

/** An open ticket for the same kind of request of this guest (asking twice is one ticket). */
const openRequestTicketFor = (
  tickets: readonly Case[],
  reservationId: string,
  kind: IntentKind,
): Case | undefined =>
  tickets.find(
    (t) =>
      !isTerminal(t.status) &&
      t.origin.detector === GUEST_REQUEST_DETECTOR &&
      t.title === LABEL[kind] &&
      t.refs.reservationIds.includes(reservationId),
  );

/** Root ticket of a ticket id (root or subticket). */
export const rootTicketOf = (tickets: readonly Case[], ticketId: string): Case | undefined =>
  tickets.find((t) => t.id === ticketId || t.subtickets.some((s) => s.id === ticketId));

/** The open ticket this guest is most likely talking about. */
const openTicketFor = (tickets: readonly Case[], reservationId: string): Case | undefined =>
  [...tickets]
    .filter((t) => !isTerminal(t.status) && t.refs.reservationIds.includes(reservationId))
    .sort(
      (a, b) =>
        Number(
          b.affectedReservations.some(
            (r) => r.reservationId === reservationId && r.relation === 'reporter',
          ),
        ) -
          Number(
            a.affectedReservations.some(
              (r) => r.reservationId === reservationId && r.relation === 'reporter',
            ),
          ) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id),
    )[0];

const ITEM_TITLE: Readonly<Record<RequestItem, string>> = {
  baby_cot: 'Baby cot',
  high_chair: 'High chair',
  towels: 'Extra towels',
  bedding: 'Extra bedding',
  other: 'Item for the flat',
};

/** A request ticket's title says what was asked: "Late check-out until 13:00", "Extra towels". */
export const requestTitle = (intent: Intent): string => {
  const d = intent.details;
  const on = d.requestedDate ? ` on ${d.requestedDate}` : '';
  switch (intent.kind) {
    case 'guest_requests_late_checkout':
      return d.requestedTime ? `Late check-out until ${d.requestedTime}` : LABEL[intent.kind];
    case 'guest_requests_early_checkin':
      return d.requestedTime ? `Early check-in from ${d.requestedTime}` : LABEL[intent.kind];
    case 'guest_requests_extension':
      return d.nights ? `Stay ${d.nights} more night${d.nights === 1 ? '' : 's'}` : LABEL[intent.kind];
    case 'guest_requests_item': {
      // Never the guest's own words in a title (they reach staff only as a redacted note).
      return d.item ? ITEM_TITLE[d.item] : LABEL[intent.kind];
    }
    case 'guest_requests_parking':
      return `Parking space${on}`;
    case 'guest_requests_cleaning':
      return `Extra cleaning${on}`;
    default:
      return LABEL[intent.kind];
  }
};

const newTicketFor = (
  intent: Intent,
  reservation: ReservationRecord,
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): ProposedCase => {
  const category = CATEGORY[intent.kind];
  const isRequest = GUEST_REQUEST_KINDS.includes(intent.kind);
  const unitId = reservation.unitResourceId;
  // The guest's own words reach staff as a redacted internal note, never a proposal or the guest view.
  const text = intent.details.text?.trim();
  const resolved = data.resolveUnit(unitId);
  const arriving = data.reservationTimes(reservation).checkInAt.getTime() > now.getTime();
  return {
    detector: isRequest ? GUEST_REQUEST_DETECTOR : 'intent',
    dedupeKey: `intent:${intent.intentId}`,
    title: isRequest ? requestTitle(intent) : LABEL[intent.kind],
    category,
    priority: applyPriorityFloors('medium', category, false, config),
    scope: RESERVATION_SCOPED.includes(category) ? 'reservation' : 'unit',
    unitIds: [unitId],
    buildingId: resolved?.building.resourceId ?? null,
    propertyId: resolved?.property.resourceId ?? null,
    affectedReservations: [
      {
        reservationId: reservation.resourceId,
        unitId,
        relation: arriving ? 'arriving' : 'reporter',
        language: reservation.guest.preferredLanguage,
      },
    ],
    owningTeam: GUEST_OWNER_TEAM,
    guestVisibility: 'always',
    isBuildingEmergency: false,
    subtickets: [],
    warnings: [],
    notes:
      isRequest && text
        ? [`The guest wrote: "${redactText(text, guestNamesOf(data, [reservation.resourceId]))}"`]
        : [],
    waitingReason: null,
    expectedResolutionAt: null,
  };
};

interface StepPlan {
  readonly title?: string;
  /** Plain card text ({guest} is replaced by the first name on the card). */
  readonly headline?: string;
  readonly why?: string;
  readonly optionPlain?: Readonly<Record<string, string>>;
  /** The guest's instant answer (guest requests only), from the same feasibility check. */
  readonly check?: RequestCheck;
  readonly summary: string;
  readonly steps: readonly ProposalStep[];
  readonly alternatives?: readonly { id: string; label: string; steps: readonly ProposalStep[] }[];
  readonly reasons: readonly Reason[];
}

interface Ctx {
  readonly intent: Intent;
  readonly reservation: ReservationRecord;
  readonly ticket: Case | null;
  readonly ticketRef: string;
  readonly input: PlannerInput;
  readonly evidence: SourceRef;
}

const contact = (ctx: Ctx, description: string): ProposalStep => ({
  kind: 'open_subticket',
  ticketId: ctx.ticketRef,
  subticket: { kind: 'contact_guest', owningTeam: GUEST_OWNER_TEAM, description },
});

const action = (
  ctx: Ctx,
  actionType: Extract<ProposalStep, { kind: 'propose_action' }>['actionType'],
  params: Extract<ProposalStep, { kind: 'propose_action' }>['params'],
  why: string,
  amountEur: number | null = null,
): ProposalStep => ({
  kind: 'propose_action',
  ticketId: ctx.ticketRef,
  actionType,
  amountEur,
  params,
  reason: why,
});

const message = (ctx: Ctx, key: Parameters<typeof guestMessage>[2]): ProposalStep =>
  guestMessage(ctx.ticketRef, ctx.reservation.resourceId, key, ctx.input.data);

const tzOf = (ctx: Ctx) =>
  ctx.input.data.resolveUnit(ctx.reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin';

const needTime = (ctx: Ctx): Result<string, DomainError> =>
  ctx.intent.details.requestedTime
    ? ok(ctx.intent.details.requestedTime)
    : err(domainError('VALIDATION_FAILED', `${ctx.intent.kind} needs details.requestedTime`));

const moveRequest = (ctx: Ctx): StepPlan => {
  const { input, reservation, intent } = ctx;
  const avoid = buildingsWithOpenIncidents(input.tickets);
  const tonight = chooseTonightOption(input.data, reservation.resourceId, input.now, avoid);
  const nights = intent.details.nights ?? 1;
  const hotel = action(
    ctx,
    'book_hotel',
    { reservationId: reservation.resourceId, nights },
    'Only when no Arbio unit is free (HOW_WE_WORK §10.3).',
  );
  const order = source('HOW_WE_WORK.md', '§10.3', 'a free Arbio unit first, a hotel only if none');
  if (tonight.actionType === 'relocate_guest') {
    const name = input.data.unit(tonight.unitId)?.profile.name ?? tonight.unitId;
    return {
      summary: `${name} is free tonight. Hold it, then offer the guest this one option; a hotel only if they decline.`,
      steps: [
        action(
          ctx,
          'relocate_guest',
          {
            reservationId: reservation.resourceId,
            toUnitId: tonight.unitId,
            holdBeforeTelling: true,
          },
          `${tonight.reason} Hold it before telling the guest (HOW_WE_WORK §10.4).`,
        ),
        message(ctx, 'moveOffer'),
      ],
      alternatives: [{ id: 'book_hotel', label: 'Book a hotel instead', steps: [hotel] }],
      reasons: [
        reason(
          'free_arbio_unit_first',
          `A free Arbio unit comes before a hotel: ${tonight.reason}`,
          [order, source('units.json', tonight.unitId, name)],
        ),
        reason('hold_before_telling', `Hold ${name} before saying anything to the guest.`, [
          source('HOW_WE_WORK.md', '§10.4', null),
        ]),
      ],
    };
  }
  return {
    summary: 'No Arbio unit in the city fits and is free tonight: book a hotel.',
    steps: [hotel, message(ctx, 'bookingChange')],
    reasons: [reason('no_free_arbio_unit', tonight.reason, [order])],
  };
};

const compensation = (ctx: Ctx): StepPlan => {
  const { ticket, reservation, input } = ctx;
  const suggestion = compensationSuggestion(ticket?.facts ?? null, reservation, input.config);
  const rule = source(
    'HOW_WE_WORK.md',
    'rules',
    'compensation by how bad and how long; never by a review threat',
  );
  if (!suggestion) {
    return {
      summary: 'No impact is recorded yet: Guest Experience decides the amount.',
      steps: [
        {
          kind: 'open_subticket',
          ticketId: ctx.ticketRef,
          subticket: {
            kind: 'decide_compensation',
            owningTeam: 'guest_experience',
            description: 'Decide compensation: no impact (nights, severity) is recorded yet.',
          },
        },
      ],
      reasons: [
        reason('no_impact_yet', 'The ticket has no recorded impact to compute an amount from.', [
          rule,
        ]),
      ],
    };
  }
  return {
    summary: `Suggested ${suggestion.amountEur} EUR: ${suggestion.basis}.`,
    steps: [
      action(
        ctx,
        'offer_compensation',
        {
          reservationId: reservation.resourceId,
          nights: suggestion.nights,
          nightlyRate: suggestion.nightlyRate,
          severity: suggestion.severity,
        },
        `Suggested from the impact: ${suggestion.basis}. A review threat or the guest's demand never changes it.`,
        suggestion.amountEur,
      ),
    ],
    reasons: [
      reason('compensation_from_impact', `${suggestion.basis} = ${suggestion.amountEur} EUR.`, [
        rule,
        source('config', `compensationShare.${suggestion.severity}`, String(suggestion.share)),
      ]),
    ],
  };
};

/** "today", "tomorrow" or "on Tue 1 Dec" for a local date in the flat's time zone. */
const dayWord = (ctx: Ctx, date: string): string => {
  const tz = tzOf(ctx);
  const today = toLocal(ctx.input.now, tz).date;
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  return `on ${formatLocal(fromLocal(date, '12:00', tz), tz, false)}`;
};

const unitName = (ctx: Ctx): string =>
  ctx.input.data.unit(ctx.reservation.unitResourceId)?.profile.name ?? 'the flat';

const noAlternative = { alternative: null } as const;

const lateCheckout = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const time = needTime(ctx);
  if (!time.ok) return time;
  const { reservation, input, ticket } = ctx;
  const a = assessLateCheckout({
    reservation,
    requestedCheckOutTime: time.value,
    data: input.data,
    jobs: input.jobs,
    changes: ticket?.reservationChanges ?? [],
    config: input.config,
  });
  const tz = tzOf(ctx);
  const day = dayWord(ctx, toLocal(a.requestedCheckOutAt, tz).date);
  const arrival = a.nextArrival ? toLocal(a.nextArrival.checkInAt, tz).time : null;
  const src = source('HOW_WE_WORK.md', '§1', 'the cleaning moves with the check-out');
  const ask = (t: string, why: string) =>
    action(
      ctx,
      'approve_late_checkout',
      { reservationId: reservation.resourceId, newCheckOutTime: t },
      why,
    );
  const fee = { feeMayApply: true } as const;
  if (a.fits) {
    const ready = a.readyAtIfApproved ? toLocal(a.readyAtIfApproved, tz).time : null;
    return ok({
      summary: `Late check-out at ${time.value} fits the cleaning plan.`,
      headline: arrival
        ? `Approve late check-out until ${time.value} for {guest}: the cleaning still finishes before the next guest at ${arrival}`
        : `Approve late check-out until ${time.value} for {guest}: no new guest arrives ${day}; the cleaning moves to ${time.value}`,
      why: arrival
        ? `The next guest checks in at ${arrival} and the moved cleaning is done by about ${ready ?? arrival}. Approving moves the cleaning in the plan too.`
        : `Nobody checks in ${day}, so the cleaning simply moves to ${time.value}. Approving moves it in the plan too. If Arbio charges for it, {guest} hears that before it is confirmed.`,
      optionPlain: {
        recommended: `Approve check-out at ${time.value}; the cleaning moves to ${time.value}.`,
      },
      steps: [ask(time.value, a.explanation)],
      reasons: [reason('late_checkout_fits', a.explanation, [src])],
      check: {
        outcome: 'possible',
        code: 'late_checkout_possible',
        values: { time: time.value },
        ...noAlternative,
        ...fee,
      },
    });
  }
  const latest = a.latestFittingCheckOutTime;
  if (!latest || latest <= reservation.checkOutTime) {
    return ok({
      summary: 'A later check-out does not fit: tell the guest today.',
      headline: `Decline the late check-out for {guest}: a new guest arrives ${day}${arrival ? ` at ${arrival}` : ''}`,
      why: `The cleaning needs the flat right after the usual check-out at ${reservation.checkOutTime}, so a later check-out would make the next guest wait. Station already told {guest}; tell them today, also when the answer is no.`,
      steps: [
        contact(
          ctx,
          'A later check-out does not fit the next arrival: tell the guest today, also when the answer is no (HOW_WE_WORK §1.2).',
        ),
      ],
      reasons: [reason('late_checkout_does_not_fit', a.explanation, [src])],
      check: {
        outcome: 'not_possible',
        code: 'late_checkout_not_possible',
        values: arrival ? { arrivalTime: arrival } : {},
        ...noAlternative,
        ...fee,
      },
    });
  }
  return ok({
    summary: `${time.value} does not fit the next arrival; ${latest} adds no delay.`,
    headline: `Offer {guest} check-out until ${latest} instead of ${time.value}: a new guest arrives ${day}${arrival ? ` at ${arrival}` : ''}`,
    why: `At ${time.value} the cleaning would finish after the next check-in; ${latest} is the latest that adds no delay. The cleaning moves to ${latest} when approved.`,
    optionPlain: {
      recommended: `Approve check-out at ${latest}; the next guest does not wait.`,
      requested_time: `Approve ${time.value} anyway: the next guest waits, so a person decides.`,
    },
    steps: [
      ask(latest, `Latest check-out that adds no delay for the next guest. ${a.explanation}`),
    ],
    alternatives: [
      {
        id: 'requested_time',
        label: `Approve ${time.value} anyway (needs a person: the next guest waits)`,
        steps: [ask(time.value, a.explanation)],
      },
    ],
    reasons: [reason('late_checkout_does_not_fit', a.explanation, [src])],
    check: {
      outcome: 'partly',
      code: 'late_checkout_until',
      values: { time: latest, ...(arrival ? { arrivalTime: arrival } : {}) },
      alternative: { kind: 'guest_requests_late_checkout', details: { requestedTime: latest } },
      ...fee,
    },
  });
};

const earlyCheckin = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const time = needTime(ctx);
  if (!time.ok) return time;
  const { reservation, input, ticket } = ctx;
  const readiness = assessArrivalReadiness({
    arriving: reservation,
    data: input.data,
    jobs: input.jobs,
    changes: ticket?.reservationChanges ?? [],
    config: input.config,
  });
  const tz = tzOf(ctx);
  const day = dayWord(ctx, reservation.arrivalDate);
  const src = source('HOW_WE_WORK.md', '§2', 'answer from the cleaning plan the same day');
  const ask = (t: string, why: string) =>
    action(
      ctx,
      'approve_early_checkin',
      { reservationId: reservation.resourceId, newCheckInTime: t },
      why,
    );
  const fee = { feeMayApply: true } as const;
  const readyTime = readiness.readyAt ? toLocal(readiness.readyAt, tz).time : null;
  if (!readyTime || readyTime <= time.value) {
    return ok({
      summary: `The flat is ready by ${time.value}.`,
      headline: `Approve early check-in at ${time.value} for {guest}: ${
        readyTime ? `the flat is clean by ${readyTime}` : 'no cleaning blocks the flat'
      } ${day}`,
      why: readyTime
        ? `The departure cleaning before {guest} finishes at about ${readyTime}, before ${time.value}. Our pages disagree on whether early check-in is paid: if it is, {guest} hears that first.`
        : `No departure cleaning is planned in the flat before {guest} arrives. Our pages disagree on whether early check-in is paid: if it is, {guest} hears that first.`,
      steps: [
        ask(
          time.value,
          readyTime
            ? `The flat is ready at about ${readyTime}.`
            : 'No departure cleaning blocks the flat.',
        ),
      ],
      reasons: [reason('early_checkin_fits', `Ready by ${time.value}.`, [src])],
      check: {
        outcome: 'possible',
        code: 'early_checkin_possible',
        values: { time: time.value },
        ...noAlternative,
        ...fee,
      },
    });
  }
  const honest = reason(
    'flat_not_ready',
    `The flat is ready at about ${readyTime} (${formatLocal(readiness.readyAt ?? input.now, tz)}), not at ${time.value}. Never ask a guest to wait without telling them until when.`,
    [src, source('HOW_WE_WORK.md', '§9', 'say until when')],
  );
  if (readyTime < reservation.checkInTime) {
    return ok({
      summary: `Not ready at ${time.value}; check-in at ${readyTime} works.`,
      headline: `Offer {guest} check-in at ${readyTime} instead of ${time.value}: the flat is clean at ${readyTime}`,
      why: `The cleaning before {guest} finishes at about ${readyTime}, so ${time.value} is too early; ${readyTime} is still earlier than the usual ${reservation.checkInTime}.`,
      optionPlain: {
        recommended: `Approve check-in at ${readyTime} and tell {guest} when the flat is ready.`,
        requested_time: `Approve ${time.value} anyway: the flat is not clean yet, so a person decides.`,
      },
      steps: [ask(readyTime, `Ready at about ${readyTime}.`), message(ctx, 'readyAt')],
      alternatives: [
        {
          id: 'requested_time',
          label: `Approve ${time.value} anyway (needs a person)`,
          steps: [ask(time.value, `Requested ${time.value}; not ready before ${readyTime}.`)],
        },
      ],
      reasons: [honest],
      check: {
        outcome: 'partly',
        code: 'early_checkin_from',
        values: { time: readyTime },
        alternative: {
          kind: 'guest_requests_early_checkin',
          details: { requestedTime: readyTime },
        },
        ...fee,
      },
    });
  }
  return ok({
    summary: `Not ready before ${readyTime}: tell the guest when it is ready.`,
    headline: `Decline the early check-in for {guest}: the flat is only clean at ${readyTime}`,
    why: `The cleaning before {guest} finishes at about ${readyTime}, which is the usual check-in time or later. Tell {guest} until when, never "please wait".`,
    steps: [message(ctx, 'readyAt')],
    reasons: [honest],
    check: {
      outcome: 'not_possible',
      code: 'early_checkin_not_possible',
      values: { time: readyTime },
      ...noAlternative,
      ...fee,
    },
  });
};

const extension = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const { reservation, input, intent } = ctx;
  const newDeparture =
    intent.details.requestedDate ?? addDays(reservation.departureDate, intent.details.nights ?? 1);
  if (newDeparture <= reservation.departureDate) {
    return err(domainError('VALIDATION_FAILED', 'The new departure must be after the current one'));
  }
  const tz = tzOf(ctx);
  const unit = unitName(ctx);
  const from = input.data.reservationTimes(reservation).checkOutAt;
  const until = fromLocal(newDeparture, reservation.checkOutTime, tz);
  const busy = input.data
    .reservationsOverlapping(reservation.unitResourceId, from, until)
    .filter((r) => r.resourceId !== reservation.resourceId);
  const src = source(
    'HOW_WE_WORK.md',
    '§3',
    'check availability, answer the same day, offer alternatives',
  );
  const fee = { feeMayApply: true } as const;
  if (busy.length === 0) {
    return ok({
      summary: `The flat is free until ${formatLocalDate(newDeparture)}.`,
      headline: `Extend {guest}'s stay to ${formatLocalDate(newDeparture)}: nobody is booked in ${unit} until then`,
      why: `${unit} is free until ${formatLocalDate(newDeparture)}. Approving moves the departure cleaning to the new last day, so no cleaner turns up mid-stay.`,
      optionPlain: {
        recommended: `Extend to ${formatLocalDate(newDeparture)}; the departure cleaning moves too.`,
      },
      steps: [
        action(
          ctx,
          'extend_stay',
          { reservationId: reservation.resourceId, newDepartureDate: newDeparture },
          `Free until ${formatLocalDate(newDeparture)}; the departure cleaning moves too (HOW_WE_WORK §3).`,
        ),
      ],
      reasons: [
        reason(
          'flat_free_for_extension',
          `Nobody is booked in the flat until ${formatLocalDate(newDeparture)}.`,
          [src],
        ),
      ],
      check: {
        outcome: 'possible',
        code: 'extension_possible',
        values: { date: newDeparture },
        ...noAlternative,
        ...fee,
      },
    });
  }
  const first = [...busy].sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate))[0];
  const bookedFrom = first ? formatLocalDate(first.arrivalDate) : '';
  const bookedDay = first ? formatLocal(fromLocal(first.arrivalDate, '12:00', tz), tz, false) : '';
  const option = findRelocationOptions(input.data, {
    reservation,
    now: from,
    until,
    startWithinHours: 0,
    avoidBuildingIds: buildingsWithOpenIncidents(input.tickets),
  })[0];
  const busySources = busy.map((r) =>
    source('reservations.json', r.resourceId, `booked from ${formatLocalDate(r.arrivalDate)}`),
  );
  const extra = Math.max(
    1,
    Math.round((Date.parse(newDeparture) - Date.parse(reservation.departureDate)) / 86_400_000),
  );
  if (option) {
    const c = option.candidate;
    return ok({
      summary: `The flat is booked from ${bookedFrom}; ${c.name} is free for the extra nights.`,
      headline: `Decline the extension: ${unit} is booked from ${bookedDay}; offer ${c.name} for the extra ${extra === 1 ? 'night' : `${extra} nights`}`,
      why: `Another guest arrives in ${unit} on ${bookedDay}. ${c.name} is free until ${formatLocalDate(newDeparture)}: a new booking by hand, and the old departure cleaning has to be removed.`,
      steps: [
        contact(
          ctx,
          `The flat is booked from ${bookedFrom}: offer ${c.name} until ${formatLocalDate(newDeparture)} as a new booking by hand, and remove the old departure cleaning (HOW_WE_WORK §3.3).`,
        ),
      ],
      reasons: [
        reason('flat_booked', `The flat is booked from ${bookedFrom}.`, [src, ...busySources]),
        reason(
          'alternative_unit',
          `${c.name} is free from ${formatLocal(new Date(c.from), tz)} until ${formatLocal(until, tz)}.`,
          [source('units.json', c.unitId, c.name)],
        ),
      ],
      check: {
        outcome: 'not_possible',
        code: 'extension_other_flat',
        values: { date: first?.arrivalDate ?? newDeparture, unit: c.name },
        ...noAlternative,
        ...fee,
      },
    });
  }
  return ok({
    summary: `The flat is booked from ${bookedFrom} and no other unit is free until ${formatLocalDate(newDeparture)}.`,
    headline: `Decline the extension for {guest}: ${unit} is booked from ${bookedDay} and no other flat is free`,
    why: `Another guest arrives on ${bookedDay} and no Arbio flat nearby is free until ${formatLocalDate(newDeparture)}. Tell {guest} today.`,
    steps: [
      contact(
        ctx,
        `The flat is booked from ${bookedFrom} and no unit is free until ${formatLocalDate(newDeparture)}: tell the guest today (HOW_WE_WORK §3.1).`,
      ),
    ],
    reasons: [
      reason(
        'no_unit_for_extension',
        `The flat is booked from ${bookedFrom}; no other Arbio unit fits until ${formatLocalDate(newDeparture)}.`,
        [src, ...busySources],
      ),
    ],
    check: {
      outcome: 'not_possible',
      code: 'extension_not_possible',
      values: { date: first?.arrivalDate ?? newDeparture },
      ...noAlternative,
      ...fee,
    },
  });
};

// -------------------------------------------------------------------------------------------
// Items, parking and extra cleaning (HOW_WE_WORK §4, §5; config/requests.ts)
// -------------------------------------------------------------------------------------------

const ITEM_TEXT: Readonly<Record<RequestItem, string>> = {
  baby_cot: 'a baby cot',
  high_chair: 'a high chair',
  towels: 'extra towels',
  bedding: 'extra bedding',
  other: 'the item the guest asked for',
};

const ITEM_NOUN: Readonly<Record<RequestItem, string>> = {
  baby_cot: 'baby cot',
  high_chair: 'high chair',
  towels: 'spare towels',
  bedding: 'spare bedding',
  other: 'such item',
};

/** The item as listed in the flat's equipment (operational only), if it is there. */
const itemInFlat = (ctx: Ctx, item: RequestItem): { name: string; where: string | null } | null => {
  const names = REQUEST_RULES.itemEquipmentNames[item];
  const found = ctx.input.data
    .unit(ctx.reservation.unitResourceId)
    ?.equipmentAndAmenities.find(
      (e) => e.status === 'operational' && names.includes(e.name.trim().toLowerCase()),
    );
  return found ? { name: found.name, where: found.location } : null;
};

/** When an item can be in the flat: before check-in for an arrival, else by the cut-off today or tomorrow. */
const itemDeadline = (ctx: Ctx): { date: string; time: string } => {
  const { reservation, input } = ctx;
  const tz = tzOf(ctx);
  const now = toLocal(input.now, tz);
  if (reservation.arrivalDate > now.date) {
    return { date: reservation.arrivalDate, time: reservation.checkInTime };
  }
  const { itemDeliverBy, itemLeadHours } = REQUEST_RULES;
  const latestStart = fromLocal(now.date, itemDeliverBy, tz).getTime() - itemLeadHours * 3_600_000;
  const date = input.now.getTime() <= latestStart ? now.date : addDays(now.date, 1);
  return { date, time: itemDeliverBy };
};

const cleaningPartner = { kind: 'cleaning_partner' as const, name: 'Cleaning partner' };

const itemRequest = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const item = ctx.intent.details.item;
  if (!item) return err(domainError('VALIDATION_FAILED', 'guest_requests_item needs details.item'));
  const { reservation } = ctx;
  const unit = unitName(ctx);
  const tz = tzOf(ctx);
  const src = source('HOW_WE_WORK.md', '§5', 'Guest Communication checks and creates a job');
  const by = itemDeadline(ctx);
  const day = dayWord(ctx, by.date);
  const what = ITEM_TEXT[item];
  if (item === 'other') {
    return ok({
      summary: 'Read what the guest asked for and check whether it can be brought.',
      headline: `Check what {guest} needs in ${unit} and whether the cleaning partner can bring it`,
      why: 'The guest described the item in their own words (see the ticket note). Arbio has no list of what each building stores, so a person checks.',
      steps: [
        contact(
          ctx,
          'Read what the guest asked for (ticket note), check whether the building or the cleaning partner has it, then bring it with a job or tell the guest today.',
        ),
      ],
      reasons: [
        reason('item_unknown', 'A free-text item: a person checks what it is and where it is.', [
          src,
        ]),
      ],
      check: {
        outcome: 'checking',
        code: 'item_checking',
        values: { item },
        alternative: null,
        feeMayApply: false,
      },
    });
  }
  const listed = itemInFlat(ctx, item);
  const deliverJob = action(
    ctx,
    'create_job',
    {
      jobType: 'deliver_item',
      unitId: reservation.unitResourceId,
      reservationId: reservation.resourceId,
      name: `Bring ${what} to ${unit}`,
      dueDate: by.date,
      scheduledDate: by.date,
    },
    `Bring ${what} to ${unit} before ${by.time} ${day} (cleaning partner).`,
  );
  const partnerTask: ProposalStep = {
    kind: 'open_subticket',
    ticketId: ctx.ticketRef,
    subticket: {
      kind: 'other',
      owningTeam: GUEST_OWNER_TEAM,
      description: `Bring ${what} to ${unit} before ${by.time} ${day}: ask the cleaning partner; Guest Communication tells the guest when it is there.`,
      externalParty: cleaningPartner,
      dueAt: fromLocal(by.date, by.time, tz).toISOString(),
    },
  };
  if (listed) {
    return ok({
      summary: `${unit} lists ${listed.name} in its equipment: tell the guest where it is.`,
      headline: `Tell {guest} where the ${listed.name.toLowerCase()} is in ${unit}`,
      why: `The equipment list of ${unit} has a ${listed.name.toLowerCase()}${listed.where ? ` (${listed.where})` : ''}. If it is missing, bring one instead.`,
      optionPlain: {
        recommended: `Tell {guest} where the ${listed.name.toLowerCase()} is.`,
        bring_one: `Bring ${what} before ${by.time} ${day} with a job for the cleaning partner.`,
      },
      steps: [
        contact(
          ctx,
          `The equipment list of ${unit} has ${listed.name}${listed.where ? ` (${listed.where})` : ''}: tell the guest where it is. If it is missing, bring one with a job.`,
        ),
      ],
      alternatives: [
        { id: 'bring_one', label: `Bring ${what} instead`, steps: [partnerTask, deliverJob] },
      ],
      reasons: [
        reason('item_in_flat', `${listed.name} is in the equipment list of the flat.`, [
          src,
          source('units.json', reservation.unitResourceId, unit),
        ]),
      ],
      check: {
        outcome: 'possible',
        code: 'item_in_flat',
        values: { item },
        alternative: null,
        feeMayApply: false,
      },
    });
  }
  return ok({
    summary: `Bring ${what} to ${unit} before ${by.time} ${day} (cleaning partner, job in the plan).`,
    headline: `Bring ${what} to ${unit} before ${by.time} ${day}`,
    why: `${unit} has no ${ITEM_NOUN[item]} in its equipment list. One tap opens the task for the cleaning partner and puts the delivery in the plan; Guest Communication stays responsible for {guest}. Arbio has no list yet of which building stores one.`,
    optionPlain: {
      recommended: `Open the cleaning-partner task and the delivery job: ${what} before ${by.time} ${day}.`,
    },
    steps: [partnerTask, deliverJob],
    reasons: [
      reason(
        'item_not_in_flat',
        `${what} is not in the equipment list of ${unit}; the cleaning partner brings it.`,
        [src, source('units.json', reservation.unitResourceId, unit)],
      ),
    ],
    check: {
      outcome: 'possible',
      code: 'item_bring',
      values: { item, date: by.date, time: by.time },
      alternative: null,
      feeMayApply: false,
    },
  });
};

/** Parking details Arbio has for the building: spaces on site and whether the flat has one. */
const parkingOf = (ctx: Ctx): { spaces: number | null; unitSpace: string | null } => {
  const resolved = ctx.input.data.resolveUnit(ctx.reservation.unitResourceId);
  const unitSpace = resolved?.unit.profile.facilities?.parking ?? null;
  const layers = [resolved?.building, resolved?.property];
  let spaces: number | null = null;
  for (const layer of layers) {
    const parking = (layer?.accessInfo as { parking?: { numberOfSpaces?: unknown } } | null)
      ?.parking;
    if (parking && typeof parking.numberOfSpaces === 'number') {
      spaces = parking.numberOfSpaces;
      break;
    }
  }
  return { spaces, unitSpace: unitSpace && unitSpace.trim() ? unitSpace.trim() : null };
};

const parkingRequest = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const { reservation, intent, input } = ctx;
  const today = toLocal(input.now, tzOf(ctx)).date;
  const start = intent.details.requestedDate ?? maxDate(reservation.arrivalDate, today);
  const end = intent.details.untilDate ?? reservation.departureDate;
  if (end < start) {
    return err(domainError('VALIDATION_FAILED', 'The last parking day is before the first'));
  }
  const dates =
    start === end ? formatLocalDate(start) : `${formatLocalDate(start)}–${formatLocalDate(end)}`;
  const src = source('HOW_WE_WORK.md', '§4', 'parking calendar, hold, payment link, then access');
  const parking = parkingOf(ctx);
  const unit = unitName(ctx);
  if (parking.spaces === 0 && !parking.unitSpace) {
    return ok({
      summary:
        'The building has no parking on site: tell the guest and recommend the nearest garage.',
      headline: `Tell {guest} there is no parking at ${unit} and recommend the nearest garage`,
      why: 'The building details list no parking spaces on site. Recommend the nearest garage today.',
      steps: [
        contact(
          ctx,
          `No parking on site per the building details: tell the guest today and recommend the nearest garage (${dates}).`,
        ),
      ],
      reasons: [reason('no_parking_on_site', 'The building lists 0 parking spaces.', [src])],
      check: {
        outcome: 'not_possible',
        code: 'parking_none_on_site',
        values: {},
        alternative: null,
        feeMayApply: false,
      },
    });
  }
  return ok({
    summary: `Check the parking calendar for ${dates} and hold a space; Station has no parking calendar.`,
    headline: `Check the parking calendar and hold a space for {guest}, ${dates}`,
    why: `${
      parking.unitSpace ? `${unit} comes with a space (${parking.unitSpace}). ` : ''
    }Station cannot see the parking calendar, so a person checks it. Hold the space with the reservation number and send the payment link; share the garage access only after payment.`,
    steps: [
      {
        kind: 'open_subticket',
        ticketId: ctx.ticketRef,
        subticket: {
          kind: 'other',
          owningTeam: GUEST_OWNER_TEAM,
          description: `Check the parking calendar for ${dates} and hold a space with the reservation number. Send the payment link; the access instructions only after payment (HOW_WE_WORK §4.3). If it is full, recommend the nearest garage.`,
        },
      },
    ],
    reasons: [
      reason(
        'no_parking_data',
        'Station has no parking calendar: a person checks and holds the space.',
        [src],
      ),
    ],
    check: {
      outcome: 'checking',
      code: 'parking_checking',
      values: { date: start },
      alternative: null,
      feeMayApply: true,
    },
  });
};

const maxDate = (a: string, b: string) => (a > b ? a : b);

const cleaningRequest = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const { reservation, intent, input } = ctx;
  const date = intent.details.requestedDate;
  if (!date) {
    return err(
      domainError('VALIDATION_FAILED', 'guest_requests_cleaning needs details.requestedDate'),
    );
  }
  const unit = unitName(ctx);
  const day = dayWord(ctx, date);
  const src = source('cleaning_and_repairs.json', reservation.unitResourceId, 'cleaning plan');
  const fee = { feeMayApply: true } as const;
  if (date <= reservation.arrivalDate || date >= reservation.departureDate) {
    return ok({
      summary: 'The day is not inside the stay (the flat is cleaned on arrival and departure).',
      headline: `Tell {guest} an extra cleaning works only between arrival and departure`,
      why: `${unit} is cleaned before {guest} arrives and after they leave; an extra cleaning fits only on a day in between.`,
      steps: [
        contact(ctx, 'The requested cleaning day is not inside the stay: tell the guest today.'),
      ],
      reasons: [
        reason('cleaning_outside_stay', 'Arrival and departure days already have a cleaning.', [
          src,
        ]),
      ],
      check: {
        outcome: 'not_possible',
        code: 'cleaning_outside_stay',
        values: { date },
        alternative: null,
        ...fee,
      },
    });
  }
  const planned = input.jobs.find(
    (j) =>
      j.unitId === reservation.unitResourceId &&
      j.department === 'housekeeping' &&
      j.status === 'not_started' &&
      j.scheduledDate === date,
  );
  if (planned) {
    return ok({
      summary: `A cleaning is already planned in ${unit} ${day}.`,
      headline: `Tell {guest} a cleaning is already planned ${day}`,
      why: `The cleaning plan already has "${planned.name}" in ${unit} ${day}, so no extra job is needed.`,
      steps: [contact(ctx, `A cleaning is already planned ${day}: tell the guest.`)],
      reasons: [reason('cleaning_already_planned', `${planned.name} is planned ${day}.`, [src])],
      check: {
        outcome: 'possible',
        code: 'cleaning_already_planned',
        values: { date },
        alternative: null,
        ...fee,
      },
    });
  }
  return ok({
    summary: `Nothing else is planned in ${unit} ${day}: plan an extra cleaning.`,
    headline: `Plan an extra cleaning of ${unit} ${day} for {guest}`,
    why: `The cleaning plan has nothing else in ${unit} ${day}. One tap puts the job in the plan; the cleaning partner confirms the time. If Arbio charges for it, {guest} hears that before it is confirmed.`,
    optionPlain: {
      recommended: `Put an extra cleaning of ${unit} ${day} into the cleaning plan.`,
    },
    steps: [
      action(
        ctx,
        'create_job',
        {
          jobType: 'extra_cleaning',
          unitId: reservation.unitResourceId,
          reservationId: reservation.resourceId,
          name: `Extra cleaning ${unit}`,
          dueDate: date,
          scheduledDate: date,
        },
        `Extra cleaning asked for by the guest ${day}; nothing else is planned in the flat that day.`,
      ),
    ],
    reasons: [
      reason('cleaning_plan_has_room', `Nothing else is planned in ${unit} ${day}.`, [src]),
    ],
    check: {
      outcome: 'possible',
      code: 'cleaning_possible',
      values: { date },
      alternative: null,
      ...fee,
    },
  });
};

/** HOW_WE_WORK §6: a backup code only for the verified guest, inside the booking window. */
export { insideBookingWindow };

const backupAccess = (ctx: Ctx): StepPlan => {
  const { reservation, input } = ctx;
  const src = source('HOW_WE_WORK.md', '§6.1', 'remote opening or a backup code');
  if (!insideBookingWindow(reservation, input.data, input.now)) {
    return {
      summary: 'Outside the booking window: no code is released.',
      steps: [
        contact(
          ctx,
          'Backup access was asked for outside the booking window: no code is released; call the guest back.',
        ),
      ],
      reasons: [
        reason(
          'outside_booking_window',
          'Codes are released only from the arrival day until check-out.',
          [src],
        ),
      ],
    };
  }
  const conflict = findBackupCodeConflict(reservation.unitResourceId, input.data);
  return {
    summary:
      'Release the backup code to the verified guest of this reservation; remote unlock as the alternative.',
    steps: [
      action(
        ctx,
        'release_backup_code',
        { reservationId: reservation.resourceId },
        'The guest cannot get in: show the backup code to the verified guest of this reservation only. The code is never stored, logged or shown here.',
      ),
    ],
    alternatives: [
      {
        id: 'remote_unlock',
        label: 'Open the door remotely',
        steps: [
          action(
            ctx,
            'remote_unlock',
            { reservationId: reservation.resourceId },
            'Open the door remotely and stay in contact until the guest is inside (HOW_WE_WORK §6.1).',
          ),
        ],
      },
    ],
    reasons: [
      reason('inside_booking_window', 'The reservation is in its booking window.', [
        src,
        source('reservations.json', reservation.resourceId, 'booking window'),
      ]),
      ...(conflict
        ? [
            reason(
              'conflicting_backup_codes',
              'Unit notes and knowledge disagree on the key box code: check on site before relying on it (RULES.md D1).',
              [source('units.json', reservation.unitResourceId, 'operationalInfo.notes')],
            ),
          ]
        : []),
    ],
  };
};

const planFor = (ctx: Ctx): Result<StepPlan, DomainError> => {
  const { intent, ticket, input } = ctx;
  switch (intent.kind) {
    case 'guest_reports_problem':
      return ok({
        summary: 'Call the guest back, find out what is wrong and open the right repair.',
        steps: [
          contact(
            ctx,
            `Call the guest back and find out what is wrong (reported via ${intent.channel}; details in the conversation).`,
          ),
          message(ctx, 'received'),
        ],
        reasons: [
          reason('fix_first', 'Guest Communication first tries to solve it with the guest.', [
            source('HOW_WE_WORK.md', 'rules', 'fix first'),
          ]),
        ],
      });
    case 'guest_requests_hotel':
    case 'guest_requests_relocation':
      return ok(moveRequest(ctx));
    case 'guest_requests_compensation':
      return ok(compensation(ctx));
    case 'guest_requests_late_checkout':
      return lateCheckout(ctx);
    case 'guest_requests_early_checkin':
      return earlyCheckin(ctx);
    case 'guest_requests_extension':
      return extension(ctx);
    case 'guest_requests_item':
      return itemRequest(ctx);
    case 'guest_requests_parking':
      return parkingRequest(ctx);
    case 'guest_requests_cleaning':
      return cleaningRequest(ctx);
    case 'guest_reports_fixed':
      return ok({
        summary: 'The guest confirmed the fix: send the closing message.',
        steps: [message(ctx, 'resolved')],
        reasons: [
          reason(
            'guest_confirmed',
            'A case closes when the fix is confirmed and the guest has been told.',
            [source('HOW_WE_WORK.md', 'rules', 'when a case is done')],
          ),
        ],
      });
    case 'guest_reports_still_broken':
      return ok({
        summary: 'Still broken after the fix: Property Management checks again.',
        steps: [
          {
            kind: 'open_subticket',
            ticketId: ctx.ticketRef,
            subticket: {
              kind: 'repair',
              owningTeam: ticket
                ? regionTeamOf(ticket, input.data)
                : (input.data.resolveUnit(ctx.reservation.unitResourceId)?.region
                    .propertyManagementTeam ?? 'property_management_de'),
              description: 'The guest says it is still broken after the fix: check again.',
            },
          },
          message(ctx, 'working'),
        ],
        reasons: [
          reason('still_broken', 'The job was closed but the problem is still there.', [
            source('HOW_WE_WORK.md', '§7', 'what often goes wrong'),
          ]),
        ],
      });
    case 'guest_confirms_move': {
      const unitId = ticket?.refs.unitIds[0] ?? ctx.reservation.unitResourceId;
      return ok({
        summary:
          'The guest agreed: move the booking, fix both cleanings, send new check-in details by hand.',
        steps: [
          action(
            ctx,
            'block_calendar',
            { unitId, reason: 'empty after the move' },
            'Block the empty flat and tell Property Management (HOW_WE_WORK §10.6).',
          ),
          {
            kind: 'open_subticket',
            ticketId: ctx.ticketRef,
            subticket: {
              kind: 'move_cleaning',
              owningTeam: 'central_ops',
              description:
                'Make sure the cleanings of both flats are right after the move (HOW_WE_WORK §10.6).',
            },
          },
          contact(
            ctx,
            'Send the new check-in details by hand: a booking moved by hand can stop the automatic messages (HOW_WE_WORK §10).',
          ),
        ],
        reasons: [
          reason(
            'guest_accepts_move',
            'The case closes only when the guest confirms; the guest did.',
            [source('HOW_WE_WORK.md', '§10.6', null), source('HOW_WE_WORK.md', '§10.7', null)],
          ),
        ],
      });
    }
    case 'guest_declines_move':
      return ok({
        summary: 'The guest does not want to move: agree how to continue.',
        steps: [
          contact(
            ctx,
            'The guest declined the move: agree how to continue (stay and repair, or cancel and refund the unused nights).',
          ),
        ],
        reasons: [
          reason(
            'guest_declines_move',
            'If no: the booking is cancelled and refunded, or the guest stays.',
            [source('HOW_WE_WORK.md', '§10.6', null)],
          ),
        ],
      });
    case 'guest_needs_backup_access':
      return ok(backupAccess(ctx));
    case 'guest_asks_question':
      return ok({
        summary: 'Answer the guest (see the conversation).',
        steps: [
          contact(ctx, 'Answer the guest question (see the conversation).'),
          message(ctx, 'received'),
        ],
        reasons: [],
      });
  }
};

/**
 * Maps a bot intent to one proposal. Typed errors: VALIDATION_FAILED (bad shape or missing
 * details), UNKNOWN_RESERVATION, UNKNOWN_TICKET, RESERVATION_NOT_IN_CASE (another guest's ticket).
 * Without a ticket the first step opens one (open_ticket) and later steps use NEW_TICKET_REF.
 */
export interface MapIntentOptions {
  /** Where the request came from when it is not a bot intent (e.g. an extracted guest case). */
  readonly trigger?: ProposalTrigger;
  /** Replaces the default "the bot understood" reason. */
  readonly origin?: Reason;
}

interface Prepared {
  readonly ctx: Ctx;
  readonly plan: StepPlan;
}

const prepare = (raw: Intent, input: PlannerInput): Result<Prepared, DomainError> => {
  const parsed = IntentSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      domainError(
        'VALIDATION_FAILED',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      ),
    );
  }
  const intent = parsed.data;
  const reservation = input.data.reservation(intent.reservationId);
  if (!reservation) {
    return err(domainError('UNKNOWN_RESERVATION', `No reservation ${intent.reservationId}`));
  }
  let ticket: Case | null = null;
  if (intent.ticketId) {
    const found = rootTicketOf(input.tickets, intent.ticketId);
    if (!found) return err(domainError('UNKNOWN_TICKET', `No ticket ${intent.ticketId}`));
    if (!found.refs.reservationIds.includes(reservation.resourceId)) {
      return err(
        domainError(
          'RESERVATION_NOT_IN_CASE',
          `${reservation.resourceId} is not part of ${found.id}`,
        ),
      );
    }
    ticket = found;
  } else if (GUEST_REQUEST_KINDS.includes(intent.kind)) {
    // One request, one ticket: never pile a late check-out onto the guest's heating ticket.
    ticket = openRequestTicketFor(input.tickets, reservation.resourceId, intent.kind) ?? null;
  } else {
    ticket = openTicketFor(input.tickets, reservation.resourceId) ?? null;
  }
  if (!ticket && NEEDS_TICKET.includes(intent.kind)) {
    return err(
      domainError(
        'UNKNOWN_TICKET',
        `${intent.kind} needs an open ticket for ${reservation.resourceId}`,
      ),
    );
  }
  const evidence = source(
    'event',
    intent.intentId,
    `${intent.kind} via ${intent.channel} (${intent.botId})`,
  );
  const ctx: Ctx = {
    intent,
    reservation,
    ticket,
    ticketRef: ticket?.id ?? NEW_TICKET_REF,
    input,
    evidence,
  };
  const plan = planFor(ctx);
  if (!plan.ok) return plan;
  return ok({ ctx, plan: plan.value });
};

/**
 * Station's instant answer to a guest request, from exactly the feasibility check the
 * proposal uses (null for intents that are not requests). Guest-safe values only.
 */
export const checkGuestRequest = (
  raw: Intent,
  input: PlannerInput,
): Result<RequestCheck | null, DomainError> => {
  const prepared = prepare(raw, input);
  if (!prepared.ok) return prepared;
  return ok(prepared.value.plan.check ?? null);
};

/**
 * Request actions a lead may let Station approve on its own (learning: after enough unchanged
 * confirmations the autonomy suggestion appears). The policy still re-checks feasibility:
 * a late check-out that does not fit stays human_only whatever the promotion says.
 */
export const AUTONOMOUS_REQUEST_ACTIONS: readonly ActionType[] = [
  'approve_late_checkout',
  'approve_early_checkin',
  'extend_stay',
];

/**
 * True when Station may carry out a guest-request proposal without a card: the request is
 * feasible (instant check "possible") and every step is a request action a lead promoted to
 * safe_auto. Anything else (items, parking, cleaning, partial answers) stays a decision card.
 */
export const requestRunsOnItsOwn = (
  proposal: Proposal,
  check: RequestCheck | null,
  config: CoreConfig,
): boolean => {
  if (check?.outcome !== 'possible') return false;
  const work = proposal.steps.filter((s) => s.kind !== 'open_ticket');
  return (
    work.length > 0 &&
    work.every(
      (s) =>
        s.kind === 'propose_action' &&
        AUTONOMOUS_REQUEST_ACTIONS.includes(s.actionType) &&
        config.actions[s.actionType].tier === 'safe_auto',
    )
  );
};

export const mapIntent = (
  raw: Intent,
  input: PlannerInput,
  opts: MapIntentOptions = {},
): Result<Proposal, DomainError> => {
  const prepared = prepare(raw, input);
  if (!prepared.ok) return prepared;
  const { ctx, plan } = prepared.value;
  const { intent, reservation, ticket, evidence } = ctx;
  const opening: ProposalStep[] = ticket
    ? []
    : [
        {
          kind: 'open_ticket',
          proposal: newTicketFor(intent, reservation, input.data, input.now, input.config),
        },
      ];
  const proposal = buildProposal(
    {
      trigger: opts.trigger ?? { kind: 'intent', ref: intent.intentId },
      ticketId: ticket?.id ?? null,
      title: plan.title ?? LABEL[intent.kind],
      summary: plan.summary,
      steps: [...opening, ...plan.steps],
      alternatives: plan.alternatives ?? [],
      reasons: [
        opts.origin ??
          reason(
            'intent',
            `The ${intent.channel} bot understood: ${LABEL[intent.kind].toLowerCase()}.`,
            [evidence],
          ),
        ...plan.reasons,
      ],
      confidence: intent.confidence,
    },
    { ids: input.ids, now: input.now },
  );
  return ok({
    ...proposal,
    ...(plan.headline ? { headline: plan.headline.slice(0, 140) } : {}),
    ...(plan.why ? { why: plan.why.slice(0, 400) } : {}),
    ...(plan.optionPlain
      ? {
          optionPlain: Object.fromEntries(
            Object.entries(plan.optionPlain).map(([k, v]) => [k, v.slice(0, 200)]),
          ),
        }
      : {}),
  });
};

/**
 * What the guest SAID is a fact, not an action: these intents also become core commands as
 * the bot (the core still decides: a bot can never confirm a fix on its own, a guest only
 * speaks for their own reservation). Apply them before recording the proposal.
 */
export const intentFactCommands = (
  raw: Intent,
  ticket: Case,
): Result<readonly Command[], DomainError> => {
  const parsed = IntentSchema.safeParse(raw);
  if (!parsed.success) return err(domainError('VALIDATION_FAILED', 'Invalid intent'));
  const intent = parsed.data;
  if (!ticket.refs.reservationIds.includes(intent.reservationId)) {
    return err(
      domainError('RESERVATION_NOT_IN_CASE', `${intent.reservationId} is not part of ${ticket.id}`),
    );
  }
  const actor = { source: 'bot' as const, botId: intent.botId };
  const moveAction = [...ticket.actions]
    .reverse()
    .find(
      (a) => (a.type === 'relocate_guest' || a.type === 'book_hotel') && a.state !== 'rejected',
    );
  const base = { caseId: ticket.id, actor, reservationId: intent.reservationId };
  switch (intent.kind) {
    case 'guest_reports_fixed':
      return ok([{ ...base, type: 'GuestReportsFixed' }]);
    case 'guest_reports_still_broken':
      return ok([
        {
          ...base,
          type: 'GuestReportsStillBroken',
          text: `Guest reports it is still broken (via ${intent.channel}).`,
        },
      ]);
    case 'guest_confirms_move':
    case 'guest_declines_move':
      return ok([
        {
          ...base,
          type: 'GuestAnswers',
          answer: intent.kind === 'guest_confirms_move' ? 'accepts' : 'declines',
          ...(moveAction ? { actionId: moveAction.id } : {}),
        },
      ]);
    default:
      return ok([]);
  }
};

/** The ticket a proposal would open (its open_ticket step), or null. */
export const newTicketOf = (proposal: Proposal): ProposedCase | null => {
  const step = proposal.steps.find((s) => s.kind === 'open_ticket');
  return step?.kind === 'open_ticket' ? step.proposal : null;
};

/** After integration opened the new ticket: the rest of the proposal, recorded on it. */
export const bindNewTicket = (proposal: Proposal, ticketId: string): Proposal => {
  const bind = (steps: readonly ProposalStep[]): ProposalStep[] =>
    steps
      .filter((s) => s.kind !== 'open_ticket')
      .map((s) => (s.ticketId === NEW_TICKET_REF ? { ...s, ticketId } : s));
  return {
    ...proposal,
    ticketId,
    steps: bind(proposal.steps),
    alternatives: proposal.alternatives.map((a) => ({ ...a, steps: bind(a.steps) })),
  };
};
