import { compensationSuggestion } from '../compensation/suggest.js';
import type { CoreConfig } from '../config/index.js';
import { applyPriorityFloors, regionTeamOf } from '../core/queries.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import { findBackupCodeConflict } from '../detectors/lock-battery.js';
import type { Proposal, ProposalStep, ProposalTrigger } from '../domain/agent.js';
import type { Case } from '../domain/case.js';
import type { Command, ProposedCase } from '../domain/commands.js';
import { type Category, GUEST_OWNER_TEAM } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { type Intent, type IntentKind, IntentSchema } from '../domain/intent.js';
import type { Reason, SourceRef } from '../domain/priority.js';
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

const RESERVATION_SCOPED: readonly Category[] = ['relocation', 'compensation', 'stay_change'];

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

const newTicketFor = (
  intent: Intent,
  reservation: ReservationRecord,
  data: ArbioDataSource,
  now: Date,
  config: CoreConfig,
): ProposedCase => {
  const category = CATEGORY[intent.kind];
  const unitId = reservation.unitResourceId;
  const resolved = data.resolveUnit(unitId);
  const arriving = data.reservationTimes(reservation).checkInAt.getTime() > now.getTime();
  return {
    detector: 'intent',
    dedupeKey: `intent:${intent.intentId}`,
    title: LABEL[intent.kind],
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
    notes: [],
    waitingReason: null,
    expectedResolutionAt: null,
  };
};

interface StepPlan {
  readonly title?: string;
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
        message(ctx, 'bookingChange'),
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
  const src = source('HOW_WE_WORK.md', '§1', 'the cleaning moves with the check-out');
  const ask = (t: string, why: string) =>
    action(
      ctx,
      'approve_late_checkout',
      { reservationId: reservation.resourceId, newCheckOutTime: t },
      why,
    );
  if (a.fits) {
    return ok({
      summary: `Late check-out at ${time.value} fits the cleaning plan.`,
      steps: [ask(time.value, a.explanation)],
      reasons: [reason('late_checkout_fits', a.explanation, [src])],
    });
  }
  const latest = a.latestFittingCheckOutTime;
  if (!latest || latest <= reservation.checkOutTime) {
    return ok({
      summary: 'A later check-out does not fit: tell the guest today.',
      steps: [
        contact(
          ctx,
          'A later check-out does not fit the next arrival: tell the guest today, also when the answer is no (HOW_WE_WORK §1.2).',
        ),
      ],
      reasons: [reason('late_checkout_does_not_fit', a.explanation, [src])],
    });
  }
  return ok({
    summary: `${time.value} does not fit the next arrival; ${latest} adds no delay.`,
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
  const src = source('HOW_WE_WORK.md', '§2', 'answer from the cleaning plan the same day');
  const ask = (t: string, why: string) =>
    action(
      ctx,
      'approve_early_checkin',
      { reservationId: reservation.resourceId, newCheckInTime: t },
      why,
    );
  const readyTime = readiness.readyAt ? toLocal(readiness.readyAt, tz).time : null;
  if (!readyTime || readyTime <= time.value) {
    return ok({
      summary: `The flat is ready by ${time.value}.`,
      steps: [
        ask(
          time.value,
          readyTime
            ? `The flat is ready at about ${readyTime}.`
            : 'No departure cleaning blocks the flat.',
        ),
      ],
      reasons: [reason('early_checkin_fits', `Ready by ${time.value}.`, [src])],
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
      steps: [ask(readyTime, `Ready at about ${readyTime}.`), message(ctx, 'readyAt')],
      alternatives: [
        {
          id: 'requested_time',
          label: `Approve ${time.value} anyway (needs a person)`,
          steps: [ask(time.value, `Requested ${time.value}; not ready before ${readyTime}.`)],
        },
      ],
      reasons: [honest],
    });
  }
  return ok({
    summary: `Not ready before ${readyTime}: tell the guest when it is ready.`,
    steps: [message(ctx, 'readyAt')],
    reasons: [honest],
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
  if (busy.length === 0) {
    return ok({
      summary: `The flat is free until ${formatLocalDate(newDeparture)}.`,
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
    });
  }
  const first = [...busy].sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate))[0];
  const bookedFrom = first ? formatLocalDate(first.arrivalDate) : '';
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
  if (option) {
    const c = option.candidate;
    return ok({
      summary: `The flat is booked from ${bookedFrom}; ${c.name} is free for the extra nights.`,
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
    });
  }
  return ok({
    summary: `The flat is booked from ${bookedFrom} and no other unit is free until ${formatLocalDate(newDeparture)}.`,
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
  });
};

/** HOW_WE_WORK §6: a backup code only for the verified guest, inside the booking window. */
export const insideBookingWindow = (
  reservation: ReservationRecord,
  dataSource: ArbioDataSource,
  now: Date,
): boolean => {
  const tz = dataSource.resolveUnit(reservation.unitResourceId)?.timeZone ?? 'Europe/Berlin';
  const opens = fromLocal(reservation.arrivalDate, '00:00', tz);
  const closes = dataSource.reservationTimes(reservation).checkOutAt;
  return opens.getTime() <= now.getTime() && now.getTime() < closes.getTime();
};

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

export const mapIntent = (
  raw: Intent,
  input: PlannerInput,
  opts: MapIntentOptions = {},
): Result<Proposal, DomainError> => {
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
  const opening: ProposalStep[] = ticket
    ? []
    : [
        {
          kind: 'open_ticket',
          proposal: newTicketFor(intent, reservation, input.data, input.now, input.config),
        },
      ];
  return ok(
    buildProposal(
      {
        trigger: opts.trigger ?? { kind: 'intent', ref: intent.intentId },
        ticketId: ticket?.id ?? null,
        title: plan.value.title ?? LABEL[intent.kind],
        summary: plan.value.summary,
        steps: [...opening, ...plan.value.steps],
        alternatives: plan.value.alternatives ?? [],
        reasons: [
          opts.origin ??
            reason(
              'intent',
              `The ${intent.channel} bot understood: ${LABEL[intent.kind].toLowerCase()}.`,
              [evidence],
            ),
          ...plan.value.reasons,
        ],
        confidence: intent.confidence,
      },
      { ids: input.ids, now: input.now },
    ),
  );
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
