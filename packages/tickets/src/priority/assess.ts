import { type CoreConfig, defaultConfig } from '../config/index.js';
import { applyPriorityFloors, higherPriority } from '../core/queries.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource, StayInWindow } from '../data/source.js';
import type { Case } from '../domain/case.js';
import type { Priority } from '../domain/enums.js';
import type { PriorityAssessment, Reason, SourceRef } from '../domain/priority.js';
import type { Job } from '../jobs/job.js';
import { replacementTierOf, sleepingPlaces } from '../relocation/replacement.js';
import { findRelocationOptions, type RelocationOption } from '../relocation/window.js';
import { addMinutes, iso, maxDate, type TimeZone, toLocal } from '../shared/time.js';
import { checkRepair, type Severity, severityOf } from './repair.js';
import { formatLocal, formatLocalDate, plural, reason, source } from './text.js';

export interface AssessPriorityOptions {
  readonly jobs?: readonly Job[];
  readonly config?: CoreConfig;
  /** Buildings never offered as a move (e.g. a building with an open incident). */
  readonly avoidBuildingIds?: readonly string[];
}

/** Who the broken flat affects right now. */
export interface AffectedStays {
  /** Guest in the flat now with at least one night left. */
  readonly inFlat: StayInWindow | null;
  readonly nightsLeft: number;
  /** Guest in the flat now who leaves today (no night left). */
  readonly leavingToday: StayInWindow | null;
  /** Next arrival within config.priority.arrivalSoonHours. */
  readonly arriving: StayInWindow | null;
}

const nightsBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const affectedStays = (
  data: ArbioDataSource,
  unitId: string,
  now: Date,
  config: CoreConfig,
): AffectedStays => {
  const tz = data.resolveUnit(unitId)?.timeZone ?? 'Europe/Berlin';
  const today = toLocal(now, tz).date;
  const soon = addMinutes(now, config.priority.arrivalSoonHours * 60);
  const stays = data.activeAndUpcoming({ unitId }, now, soon);
  const current = stays.find((s) => s.relation === 'in_stay') ?? null;
  const nightsLeft = current ? nightsBetween(today, current.reservation.departureDate) : 0;
  return {
    inFlat: current && nightsLeft > 0 ? current : null,
    nightsLeft,
    leavingToday: current && nightsLeft <= 0 ? current : null,
    arriving: stays.find((s) => s.relation === 'arriving') ?? null,
  };
};

const BASE_BY_SEVERITY: Readonly<Record<Severity, Priority>> = {
  minor: 'low',
  major: 'low',
  severe: 'medium',
};

const TIER_TEXT: Readonly<Record<RelocationOption['candidate']['tier'], string>> = {
  same_building_same_type: 'same building, same type',
  same_building_equal_or_better: 'same building, equal or better',
  same_property: 'same property',
  same_city: 'same city',
};

const rsvSource = (r: ReservationRecord, note: string): SourceRef =>
  source('reservations.json', r.resourceId, note);

interface Ctx {
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config: CoreConfig;
  readonly tz: TimeZone;
  readonly unitName: string;
}

const severityReason = (ticket: Case, ctx: Ctx): Reason => {
  const s = severityOf(ticket, ctx.config);
  return reason(
    'severity',
    `${ticket.category.replaceAll('_', ' ')} in ${ctx.unitName} is a ${s.severity} problem${
      s.from === 'impact' ? ' (as reported)' : ''
    }.`,
    [
      s.from === 'impact'
        ? source('event', ticket.id, 'facts.impact.severity')
        : source('config', `priority.severityByCategory.${ticket.category}`, s.severity),
    ],
  );
};

const inFlatReason = (stay: StayInWindow, nightsLeft: number, ctx: Ctx): Reason =>
  reason(
    'guest_in_flat',
    `In the flat now: ${plural(stay.reservation.guest.composition.numberOfGuests, 'guest')}, ${plural(
      nightsLeft,
      'night',
    )} left (check-out ${formatLocal(stay.times.checkOutAt, ctx.tz)}).`,
    [rsvSource(stay.reservation, 'in the flat now')],
  );

const arrivalReason = (stay: StayInWindow, ctx: Ctx, text: string): Reason =>
  reason(
    `arrival_within_${ctx.config.priority.arrivalSoonHours}h`,
    `${text}: ${plural(stay.reservation.guest.composition.numberOfGuests, 'guest')}, check-in ${formatLocal(
      stay.times.checkInAt,
      ctx.tz,
    )} (within ${ctx.config.priority.arrivalSoonHours} h).`,
    [
      rsvSource(stay.reservation, 'next arrival'),
      source('config', 'priority.arrivalSoonHours', String(ctx.config.priority.arrivalSoonHours)),
    ],
  );

const freeUnitReasons = (
  option: RelocationOption,
  subject: StayInWindow,
  isArrival: boolean,
  ctx: Ctx,
  jobs: readonly Job[],
): Reason[] => {
  const c = option.candidate;
  const sameBuilding = c.tier.startsWith('same_building');
  const from = new Date(c.from);
  const after =
    option.blockingReservationIds.length > 0
      ? ` after the current stay ends ${formatLocal(option.vacantFrom, ctx.tz)} and the departure cleaning`
      : '';
  const cleaningJobs = jobs.filter(
    (j) =>
      j.unitId === c.unitId &&
      j.type === 'departure_cleaning' &&
      j.reservationId !== null &&
      option.blockingReservationIds.includes(j.reservationId),
  );
  const guests = subject.reservation.guest.composition.numberOfGuests;
  return [
    reason(
      sameBuilding ? 'free_unit_same_building' : 'free_unit_same_property',
      `${c.name} (${TIER_TEXT[c.tier]}) fits ${plural(guests, 'guest')} and is free from ${formatLocal(
        from,
        ctx.tz,
      )}${after} until check-out ${formatLocal(new Date(c.to), ctx.tz)}: propose moving the ${
        isArrival ? 'arriving booking' : 'guest'
      }, so the repair can wait (low).`,
      [
        source('units.json', c.unitId, c.name),
        ...option.blockingReservationIds.map((id) =>
          source(
            'reservations.json',
            id,
            `in ${c.name} until ${formatLocal(option.vacantFrom, ctx.tz)}`,
          ),
        ),
        ...cleaningJobs.map((j) =>
          source('cleaning_and_repairs.json', String(j.jobId), 'departure cleaning'),
        ),
        source('HOW_WE_WORK.md', '§10.3', 'replacement order'),
        source(
          'config',
          'priority.relocationStartWithinHours',
          String(ctx.config.priority.relocationStartWithinHours),
        ),
      ],
    ),
    reason('hold_before_telling', `Hold ${c.name} before saying anything to the guest.`, [
      source('HOW_WE_WORK.md', '§10.4', null),
    ]),
    reason(
      'one_option',
      'Offer the guest this one option with an honest apology and ask whether they are happy to move.',
      [source('HOW_WE_WORK.md', '§10.5', null)],
    ),
    c.downgrade
      ? reason('downgrade', `Downgrade, say it clearly: ${c.downgradeNote ?? ''}.`, [
          source('HOW_WE_WORK.md', '§10.5', 'any downgrade said clearly'),
        ])
      : reason(
          'no_downgrade',
          `No downgrade: ${plural(ctx.data.unit(c.unitId)?.bedrooms ?? 0, 'bedroom')}, sleeps ${option.sleeps}.`,
          [source('units.json', c.unitId, c.name)],
        ),
  ];
};

/** Why each other unit in the same building / property cannot take the guest. */
const unavailableUnits = (
  subject: ReservationRecord,
  until: Date,
  ctx: Ctx,
  avoid: ReadonlySet<string>,
): { readonly text: string; readonly sources: readonly SourceRef[] } => {
  const { data, now } = ctx;
  const origin = data.resolveUnit(subject.unitResourceId);
  if (!origin) return { text: '', sources: [] };
  const guests = subject.guest.composition.numberOfGuests;
  const pets = subject.guest.composition.pets;
  const parts: string[] = [];
  const sources: SourceRef[] = [];
  for (const unit of data.unitsInCity(origin.cityName)) {
    const tier = replacementTierOf(data, origin.unit.resourceId, unit.resourceId);
    const resolved = data.resolveUnit(unit.resourceId);
    if (!resolved || resolved.property.resourceId !== origin.property.resourceId) continue;
    if (unit.resourceId === origin.unit.resourceId) continue;
    const name = unit.profile.name;
    if (!tier) {
      parts.push(`${name}: smaller`);
      continue;
    }
    if (avoid.has(resolved.building.resourceId)) {
      parts.push(`${name}: building has an open incident`);
      continue;
    }
    if (unit.maxOccupancy < guests || sleepingPlaces(unit) < guests) {
      parts.push(`${name}: too small`);
      continue;
    }
    if (unit.maxPetsAllowed < pets) {
      parts.push(`${name}: no pets`);
      continue;
    }
    const busy = data
      .reservationsOverlapping(unit.resourceId, now, until)
      .filter((r) => r.resourceId !== subject.resourceId);
    parts.push(
      busy.length === 0
        ? `${name}: not free in time`
        : `${name}: booked ${busy
            .map((r) => `${formatLocalDate(r.arrivalDate)}–${formatLocalDate(r.departureDate)}`)
            .join(', ')}`,
    );
    for (const r of busy) {
      sources.push(
        source(
          'reservations.json',
          r.resourceId,
          `${name} ${formatLocalDate(r.arrivalDate)}–${formatLocalDate(r.departureDate)}, ${plural(
            r.guest.composition.numberOfGuests,
            'guest',
          )}`,
        ),
      );
    }
  }
  return { text: parts.join('; '), sources };
};

const noFreeUnitReason = (
  subject: StayInWindow,
  inFlat: boolean,
  ctx: Ctx,
  avoid: ReadonlySet<string>,
): Reason => {
  const { text, sources } = unavailableUnits(
    subject.reservation,
    subject.times.checkOutAt,
    ctx,
    avoid,
  );
  const consequence = inFlat
    ? 'the repair is urgent because the guest is in the flat now'
    : 'the repair is high: it must be done before the arrival';
  return reason(
    'no_free_unit',
    `No suitable free unit in the same building or property for the rest of the stay${
      text ? ` (${text})` : ''
    }: ${consequence}.`,
    [...sources, source('HOW_WE_WORK.md', '§10.3', 'same building, then nearby')],
  );
};

const withSafetyFloor = (
  ticket: Case,
  priority: Priority,
  reasons: readonly Reason[],
  config: CoreConfig,
): { priority: Priority; reasons: Reason[] } => {
  if (ticket.category !== 'safety') return { priority, reasons: [...reasons] };
  const floor = applyPriorityFloors(
    'low',
    'safety',
    ticket.facts?.vulnerableGuests ?? false,
    config,
  );
  const floored = higherPriority(priority, floor);
  if (floored === priority) return { priority, reasons: [...reasons] };
  return {
    priority: floored,
    reasons: [
      reason('safety_floor', `Safety problem: never below ${floor}.`, [
        source('config', 'priorityFloors.safety', floor),
      ]),
      ...reasons,
    ],
  };
};

/**
 * Building-aware priority for one ticket (rules table in docs/specs/STATUS-lane-B.md):
 * - not a repair → priority unchanged;
 * - nobody in the flat and nobody arriving soon → severe: medium, else low (HOW_WE_WORK §7.2);
 * - a suitable free unit (same building, then same property; fits guests, beds and pets; free
 *   from within relocationStartWithinHours until the check-out) → low and a relocation
 *   candidate (high instead when the next guest still arrives in the broken flat soon);
 * - no free unit → urgent when a guest is in the flat now, high when one arrives soon;
 * - safety cases never go below their floor.
 * Deterministic: depends only on the ticket, the data, now and config. No guest names.
 */
export const assessPriority = (
  ticket: Case,
  data: ArbioDataSource,
  now: Date,
  opts: AssessPriorityOptions = {},
): PriorityAssessment => {
  const config = opts.config ?? defaultConfig;
  const base = { ticketId: ticket.id, previousPriority: ticket.priority, assessedAt: iso(now) };
  const check = checkRepair(ticket, config);
  const resolved = check.repair ? data.resolveUnit(check.unitId) : undefined;
  if (!check.repair || !resolved) {
    return {
      ...base,
      priority: ticket.priority,
      relocation: null,
      reasons: [
        reason(
          'not_a_repair',
          `Not a repair in one flat (${check.repair ? 'unknown unit' : check.why}): priority unchanged.`,
          [],
        ),
      ],
    };
  }
  const ctx: Ctx = {
    data,
    now,
    config,
    tz: resolved.timeZone,
    unitName: resolved.unit.profile.name,
  };
  const avoid = new Set(opts.avoidBuildingIds ?? []);
  const stays = affectedStays(data, check.unitId, now, config);
  const severity = severityReason(ticket, ctx);
  const context: Reason[] = [];
  if (stays.inFlat) context.push(inFlatReason(stays.inFlat, stays.nightsLeft, ctx));
  if (stays.leavingToday) {
    context.push(
      reason(
        'guest_leaves_today',
        `The guest in the flat leaves today (check-out ${formatLocal(stays.leavingToday.times.checkOutAt, ctx.tz)}).`,
        [rsvSource(stays.leavingToday.reservation, 'leaves today')],
      ),
    );
  }

  const subject = stays.inFlat ?? stays.arriving;
  if (!subject) {
    const priority = BASE_BY_SEVERITY[check.severity];
    const result = withSafetyFloor(
      ticket,
      priority,
      [
        reason(
          'flat_empty',
          `Nobody is in the flat and nobody arrives within ${config.priority.arrivalSoonHours} h: the repair can wait (${priority}).`,
          [
            source('HOW_WE_WORK.md', '§7.2', 'less urgent means after the guest leaves'),
            source('units.json', check.unitId, resolved.unit.profile.name),
          ],
        ),
        severity,
        ...context,
      ],
      config,
    );
    return { ...base, ...result, relocation: null };
  }

  const isArrival = subject === stays.arriving;
  const options = findRelocationOptions(data, {
    reservation: subject.reservation,
    // An arriving guest moves in at their own check-in, not now.
    now: isArrival ? maxDate(now, subject.times.checkInAt) : now,
    until: subject.times.checkOutAt,
    startWithinHours: config.priority.relocationStartWithinHours,
    avoidBuildingIds: [...avoid],
    maxTier: 'same_property',
  });
  const best = options[0];
  if (isArrival) {
    context.push(arrivalReason(subject, ctx, 'Arriving in the flat soon'));
  }

  if (best) {
    const free = freeUnitReasons(best, subject, isArrival, ctx, opts.jobs ?? []);
    const nextArrival = stays.inFlat && stays.arriving ? stays.arriving : null;
    if (nextArrival) {
      const result = withSafetyFloor(
        ticket,
        'high',
        [
          arrivalReason(
            nextArrival,
            ctx,
            'The next guest still arrives in the broken flat, so the repair is high even though the current guest can move',
          ),
          ...free,
          severity,
          ...context,
        ],
        config,
      );
      return { ...base, ...result, relocation: best.candidate };
    }
    const result = withSafetyFloor(ticket, 'low', [...free, severity, ...context], config);
    return { ...base, ...result, relocation: best.candidate };
  }

  const priority: Priority = stays.inFlat ? 'urgent' : 'high';
  const result = withSafetyFloor(
    ticket,
    priority,
    [noFreeUnitReason(subject, stays.inFlat !== null, ctx, avoid), ...context, severity],
    config,
  );
  return { ...base, ...result, relocation: null };
};
