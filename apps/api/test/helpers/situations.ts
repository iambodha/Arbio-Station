/**
 * Test-only: plays the situations of situations.json through the real intake path on a
 * simulated clock (the product has no demo mode; this is the scenario harness for API tests).
 */
import {
  type ArbioDataSource,
  type DomainError,
  isTerminal,
  type Result,
  type SimulatedClock,
  situationEvents,
} from '@arbio-station/tickets';
import {
  DEMO_ENABLED_CONDITIONALS,
  DEMO_SITUATIONS,
  DEMO_BOOTSTRAP as SITUATION_BOOTSTRAP,
  DEMO_EVENT_MAP as SITUATION_EVENT_MAP,
  type DemoIntake as SituationIntake,
} from '../../../../packages/tickets/test/scenarios/situation-script.js';
import type { IntakeResult, Station } from '../../src/station/station.js';

export { SITUATION_BOOTSTRAP, SITUATION_EVENT_MAP, type SituationIntake };

/** The snapshot: Sat 28 Nov 2026, 10:00 in Berlin. */
export const SNAPSHOT_START = '2026-11-28T09:00:00.000Z';

const TICK_MINUTES = 30;

export interface SituationStep {
  readonly key: string;
  readonly outcome: 'handled' | 'skipped_conditional' | 'noted' | 'unmapped';
  readonly errors: readonly { readonly kind: string; readonly code: string }[];
}

export const runSituationIntake = (
  station: Station,
  intake: SituationIntake,
): Promise<Result<IntakeResult, DomainError>> => {
  switch (intake.kind) {
    case 'guest_case':
      return station.intakeGuestCase({ ...intake.payload, guestConfirmed: true });
    case 'intent':
      return station.intakeIntent(intake.payload);
    case 'external_event':
      return station.intakeExternalEvent(intake.payload);
    case 'job_change':
      return station.rescheduleJob({
        jobId: intake.jobId,
        scheduledDate: intake.scheduledDate,
        scheduledTime: intake.scheduledTime,
        reason: intake.reason,
      });
    case 'detector_sweep':
      return station.detectorSweep();
  }
};

const runAll = async (station: Station, intakes: readonly SituationIntake[]) => {
  const errors: { kind: string; code: string }[] = [];
  for (const intake of intakes) {
    const r = await runSituationIntake(station, intake);
    if (!r.ok) errors.push({ kind: intake.kind, code: r.error.code });
  }
  return errors;
};

/** The open problems at the snapshot, then a detector sweep. */
export const bootstrapSituations = (station: Station) => runAll(station, SITUATION_BOOTSTRAP);

/** Plays the events after the clock up to `until`, ticking every 30 min and after each event. */
export const advanceSituations = async (
  station: Station,
  clock: SimulatedClock,
  pack: ArbioDataSource,
  until: Date,
): Promise<readonly SituationStep[]> => {
  const from = clock.now();
  const enabled = new Set(DEMO_ENABLED_CONDITIONALS);
  const steps: SituationStep[] = [];
  const moveTo = async (target: Date) => {
    while (clock.now().getTime() < target.getTime()) {
      clock.set(
        new Date(Math.min(clock.now().getTime() + TICK_MINUTES * 60_000, target.getTime())),
      );
      await station.tick();
    }
  };
  const due = situationEvents(pack, DEMO_SITUATIONS).filter(
    (e) => e.at.getTime() > from.getTime() && e.at.getTime() <= until.getTime(),
  );
  for (const event of due) {
    await moveTo(event.at);
    if (event.conditional && !enabled.has(event.key)) {
      steps.push({ key: event.key, outcome: 'skipped_conditional', errors: [] });
      continue;
    }
    const mapped = SITUATION_EVENT_MAP[event.key];
    if (mapped) {
      steps.push({ key: event.key, outcome: 'handled', errors: await runAll(station, mapped) });
      await station.tick();
      continue;
    }
    const reservationId = event.refs.reservationResourceId;
    const ticket = reservationId
      ? (await station.tickets()).find(
          (t) => !isTerminal(t.status) && t.refs.reservationIds.includes(reservationId),
        )
      : undefined;
    const noted = ticket
      ? await station.intakeExternalEvent({
          schemaVersion: 1,
          eventId: `situation-note ${event.key}`,
          kind: 'outside_world',
          occurredAt: event.at.toISOString(),
          ticketId: ticket.id,
          text: `Situation event ${event.key}: see situations.json.`,
        })
      : null;
    steps.push({
      key: event.key,
      outcome: noted ? 'noted' : 'unmapped',
      errors: noted && !noted.ok ? [{ kind: 'note', code: noted.error.code }] : [],
    });
    await station.tick();
  }
  await moveTo(until);
  return steps;
};
