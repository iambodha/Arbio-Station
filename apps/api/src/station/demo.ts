import {
  type ArbioDataSource,
  DEMO_BOOTSTRAP,
  DEMO_ENABLED_CONDITIONALS,
  DEMO_EVENT_MAP,
  DEMO_SITUATIONS,
  type DemoIntake,
  type DomainError,
  domainError,
  err,
  isTerminal,
  type Result,
  type SimulatedClock,
  situationEvents,
} from '@arbio-station/tickets';
import type { IntakeResult, Station } from './station.js';

/** The snapshot: Sat 28 Nov 2026, 10:00 in Berlin. */
export const DEMO_START = '2026-11-28T09:00:00.000Z';

/** Ticks between situation events while the demo clock moves. */
export const DEMO_TICK_MINUTES = 30;

export interface DemoStep {
  readonly key: string;
  readonly outcome: 'handled' | 'skipped_conditional' | 'noted' | 'unmapped';
  readonly errors: readonly { readonly kind: string; readonly code: string }[];
}

export interface AdvanceReport {
  readonly from: string;
  readonly to: string;
  readonly steps: readonly DemoStep[];
}

/** One scripted input through the real intake path (same Zod schemas, same handlers). */
export const runDemoIntake = async (
  station: Station,
  intake: DemoIntake,
): Promise<Result<IntakeResult, DomainError>> => {
  switch (intake.kind) {
    case 'guest_case':
      return station.intakeGuestCase(intake.payload);
    case 'intent': {
      if (intake.ticketExtractionId) {
        const matches = (await station.tickets()).filter(
          (c) =>
            c.refs.reservationIds.includes(intake.payload.reservationId) &&
            c.factsHistory.some((f) => f.extractionId === intake.ticketExtractionId),
        );
        if (matches.length !== 1)
          return err(
            domainError(
              'UNKNOWN_TICKET',
              'Scripted extraction reference must identify exactly one case',
            ),
          );
        return station.intakeIntent({ ...intake.payload, ticketId: matches[0]?.id });
      }
      return station.intakeIntent(intake.payload);
    }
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

const runAll = async (station: Station, intakes: readonly DemoIntake[]) => {
  const errors: { kind: string; code: string }[] = [];
  for (const intake of intakes) {
    const r = await runDemoIntake(station, intake);
    if (!r.ok) errors.push({ kind: intake.kind, code: r.error.code });
  }
  return errors;
};

/** What the team sees at the snapshot: the open problems, then a detector sweep. */
export const bootstrapDemo = async (station: Station): Promise<readonly DemoStep[]> => {
  const errors = await runAll(station, DEMO_BOOTSTRAP);
  return [{ key: 'bootstrap', outcome: 'handled', errors }];
};

/**
 * An event without a mapping becomes a neutral note on the open ticket of the reservation it
 * names (it points to situations.json; its text is not copied, it may contain names).
 */
const noteFor = async (
  station: Station,
  event: {
    readonly key: string;
    readonly at: Date;
    readonly refs: { readonly reservationResourceId?: string | undefined };
  },
) => {
  const reservationId = event.refs.reservationResourceId;
  if (!reservationId) return null;
  const candidates = (await station.tickets()).filter(
    (t) => !isTerminal(t.status) && t.refs.reservationIds.includes(reservationId),
  );
  if (candidates.length !== 1) return null;
  const ticket = candidates[0];
  if (!ticket) return null;
  return station.intakeExternalEvent({
    schemaVersion: 1,
    eventId: `demo-note ${event.key}`,
    kind: 'outside_world',
    occurredAt: event.at.toISOString(),
    ticketId: ticket.id,
    text: `Situation event ${event.key}: see situations.json.`,
  });
};

/**
 * Plays situations.json events after the demo clock up to `until`, through the real intake
 * path, with tick in between (every DEMO_TICK_MINUTES and after each event). "If …" events run
 * only when listed in DEMO_ENABLED_CONDITIONALS.
 */
export const advanceDemo = async (
  station: Station,
  clock: SimulatedClock,
  pack: ArbioDataSource,
  until: Date,
): Promise<AdvanceReport> => {
  const from = clock.now();
  const enabled = new Set(DEMO_ENABLED_CONDITIONALS);
  const steps: DemoStep[] = [];
  const moveTo = async (target: Date) => {
    while (clock.now().getTime() < target.getTime()) {
      const next = Math.min(clock.now().getTime() + DEMO_TICK_MINUTES * 60_000, target.getTime());
      clock.set(new Date(next));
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
    const mapped = DEMO_EVENT_MAP[event.key];
    if (mapped) {
      steps.push({ key: event.key, outcome: 'handled', errors: await runAll(station, mapped) });
    } else {
      const noted = await noteFor(station, event);
      steps.push({
        key: event.key,
        outcome: noted ? 'noted' : 'unmapped',
        errors: noted && !noted.ok ? [{ kind: 'note', code: noted.error.code }] : [],
      });
    }
    await station.tick();
  }
  await moveTo(until);
  return { from: from.toISOString(), to: clock.now().toISOString(), steps };
};
