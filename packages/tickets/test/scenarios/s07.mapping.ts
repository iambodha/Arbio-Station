/**
 * S07 · Can I stay one more week? (Hofgarten, Vienna). Hand mapping, no LLM.
 *
 * Arjun (rsv-42e3c5922f83, Top 3, 1 guest, until Mon 30.11 10:00) asked at 08:05 to stay until
 * 7 December. Lane B adds an open repair in his flat (assumption: the pack has none; we use a
 * broken shower) to show building-aware priority: while Hofgarten Penthouse (Top 12) is free
 * after Sunday 10:00 the repair is low and a move is proposed; the 14:20 Airbnb booking for
 * Top 12 (29.11–2.12, 2 guests) takes the last free unit and the repair becomes urgent.
 */
import type { PlannerInput, PlannerTrigger } from '../../src/agent/planner.js';
import { createRulePlanner } from '../../src/agent/rule-planner.js';
import { defaultConfig } from '../../src/config/index.js';
import type { ArbioDataSource } from '../../src/data/source.js';
import type { Case } from '../../src/domain/case.js';
import type { CommandInput } from '../../src/domain/commands.js';
import type { CaseEvent } from '../../src/domain/events.js';
import { GuestCaseInputSchema } from '../../src/domain/guest-case.js';
import type { NewReservation, OccupancyChange } from '../../src/domain/priority.js';
import { jobFromRecord } from '../../src/jobs/job.js';
import { assessPriority } from '../../src/priority/assess.js';
import {
  applyOccupancyChanges,
  reassessOnOccupancyChange,
  syntheticReservationId,
} from '../../src/priority/occupancy.js';
import type { SituationEvent, SituationHandler } from '../../src/simulation/harness.js';
import { bot, guestCase, must, system, type TestWorld } from '../fixtures.js';
import { ARJUN, TOP12 } from '../priority/lane-b-fixtures.js';

export const NEW_BOOKING_KEY = 'S07 2026-11-28T14:20';
export const NEW_BOOKING_ID = syntheticReservationId(NEW_BOOKING_KEY);

export interface S07State {
  repairId: string;
  stayId: string;
  /** Data as the core sees it now: the pack plus every occupancy change so far. */
  data: ArbioDataSource;
  changes: OccupancyChange[];
  snapshots: Record<string, Case>;
  reassessEvents: CaseEvent[];
}

/** The 14:20 event as a new booking. The pack has no reservation id for it: synthetic, no names. */
export const newBookingFrom = (event: SituationEvent, data: ArbioDataSource): OccupancyChange => {
  const unit = data.resolveUnit(TOP12);
  const reservation: NewReservation = {
    resourceId: syntheticReservationId(event.key),
    unitId: TOP12,
    arrivalDate: '2026-11-29',
    departureDate: '2026-12-02',
    checkInTime: unit?.checkInTime ?? '15:00',
    checkOutTime: unit?.checkOutTime ?? '10:00',
    numberOfGuests: 2,
    channelName: 'airbnbOfficial',
    paymentState: 'paid',
    preferredLanguage: 'en',
  };
  return {
    kind: 'new_booking',
    at: event.at.toISOString(),
    source: { file: 'situations.json', id: event.key, note: 'S07: new Airbnb booking for Top 12' },
    reservation,
  };
};

const RULES = createRulePlanner();

const plannerInputFor = (
  world: TestWorld,
  tickets: readonly Case[],
  data: ArbioDataSource,
  trigger: PlannerTrigger,
): PlannerInput => ({
  trigger,
  tickets,
  data,
  jobs: world.plan.snapshot(),
  config: defaultConfig,
  now: world.clock.now(),
  ids: world.ids,
});

export const setupS07 = async (world: TestWorld): Promise<S07State> => {
  const { service } = world;
  const exec = async (input: CommandInput) => must(await service.execute(input));
  const stay = must(
    await service.openFromGuestCase(
      guestCase({
        extractionId: 'S07-stay-0805',
        conversationId: 'conv-s07-extension',
        reservationId: ARJUN,
        reportedAt: '2026-11-28T08:05:00+01:00',
        category: 'stay_change',
        title: 'Stay one more week, until Monday 7 December',
        summary:
          'Asks to extend until 7 December, ideally in the same flat; invoice to the company.',
        suggestedPriority: 'medium',
        vulnerableGuests: false,
        guestRequests: [{ kind: 'extension', requestedDate: '2026-12-07' }],
      }),
      bot,
    ),
  ).case;
  const repair = must(
    await service.openFromGuestCase(
      guestCase({
        extractionId: 'S07-shower-0930',
        conversationId: 'conv-s07-shower',
        reservationId: ARJUN,
        reportedAt: '2026-11-28T09:30:00+01:00',
        category: 'equipment',
        title: 'Shower in the bathroom does not work',
        summary: 'No water from the shower head; the bath tap works.',
        suggestedPriority: 'medium',
        vulnerableGuests: false,
        symptoms: ['no water from the shower'],
        selfHelpTried: [],
        impact: { nightsAffected: 2, severity: 'major' },
      }),
      bot,
    ),
  ).case;
  const data = service.data;
  const now = world.clock.now();
  // Building-aware priority at intake: the system applies it, the agent proposes the move.
  const assessment = assessPriority(repair, data, now, { jobs: data.jobs().map(jobFromRecord) });
  await exec({ type: 'ApplyPriorityAssessment', caseId: repair.id, actor: system, assessment });
  const proposals = await RULES.plan(
    plannerInputFor(world, await service.list(), data, {
      kind: 'guest_case',
      guestCase: GuestCaseInputSchema.parse(
        guestCase({ extractionId: 'S07-shower-0930', reservationId: ARJUN, category: 'equipment' }),
      ),
      ticketId: repair.id,
    }),
  );
  for (const proposal of proposals) {
    await exec({ type: 'RecordProposal', caseId: repair.id, actor: bot, proposal });
  }
  return {
    repairId: repair.id,
    stayId: stay.id,
    data,
    changes: [],
    snapshots: {},
    reassessEvents: [],
  };
};

export const handlersS07 = (world: TestWorld, s: S07State): Record<string, SituationHandler> => {
  const { service } = world;
  const exec = async (input: CommandInput) => must(await service.execute(input));
  const note = (text: string) => async () => {
    await exec({ type: 'AddInternalNote', caseId: s.stayId, actor: bot, text });
  };
  return {
    'S07 2026-11-28T12:00': note(
      'Guest asks for a confirmation today: the company approves the cost by Monday.',
    ),
    [NEW_BOOKING_KEY]: async (event) => {
      const change = newBookingFrom(event, service.data);
      s.changes.push(change);
      s.data = applyOccupancyChanges(service.data, s.changes);
      const commands = reassessOnOccupancyChange({
        change,
        tickets: await service.list(),
        data: s.data,
        jobs: world.plan.snapshot(),
        now: world.clock.now(),
      });
      for (const command of commands) s.reassessEvents.push(...(await exec(command)).events);
      // The agent reacts to the same change: no free unit any more → repair now.
      const proposals = await RULES.plan(
        plannerInputFor(world, await service.list(), s.data, { kind: 'occupancy_change', change }),
      );
      for (const proposal of proposals) {
        if (proposal.ticketId) {
          await exec({ type: 'RecordProposal', caseId: proposal.ticketId, actor: bot, proposal });
        }
      }
    },
    'S07 2026-11-28T16:00': note(
      'If another flat: the guest needs a proper desk and a stable internet connection.',
    ),
    'S07 2026-11-29T10:00': note('Guest asks whether the nightly price can stay the same.'),
  };
};

export const checkpointsS07 = (
  world: TestWorld,
  s: S07State,
): Record<string, () => Promise<void>> => {
  const snap = (name: string) => async () => {
    s.snapshots[name] = (await world.service.get(s.repairId)) as Case;
  };
  return {
    '2026-11-28T14:15:00+01:00': snap('14:15'),
    '2026-11-28T14:25:00+01:00': snap('14:25'),
  };
};
