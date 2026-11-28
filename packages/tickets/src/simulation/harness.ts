import type { SituationEventKind } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import { type SimulatedClock, toLocal } from '../shared/time.js';

/**
 * Situation replay harness. Loads situations.json, runs "what can still happen" in time order
 * on a SimulatedClock, and calls tick between events. Events whose text starts with "If"
 * only happen when a test enables them (README: "Events that start with 'If' only happen if
 * someone acts, or does not"). Mapping raw events to commands is done by hand per scenario.
 */
export interface SituationEvent {
  readonly situationId: string;
  readonly index: number;
  readonly at: Date;
  readonly kind: SituationEventKind;
  readonly by: string;
  readonly text: string;
  readonly refs: {
    readonly reservationResourceId?: string | undefined;
    readonly smartLockResourceId?: string | undefined;
    readonly unitResourceId?: string | undefined;
  };
  readonly conditional: boolean;
  /** Stable key used by mapping files, e.g. "S04 2026-11-28T10:40". */
  readonly key: string;
}

export const eventKey = (situationId: string, at: Date): string => {
  const local = toLocal(at, 'Europe/Berlin');
  return `${situationId} ${local.date}T${local.time}`;
};

export const situationEvents = (
  data: ArbioDataSource,
  situationIds: readonly string[],
): readonly SituationEvent[] =>
  situationIds
    .flatMap((id) => {
      const situation = data.situation(id);
      if (!situation) throw new Error(`Unknown situation ${id}`);
      return situation.whatCanStillHappen.map((e, index) => {
        const at = new Date(e.at);
        return {
          situationId: id,
          index,
          at,
          kind: e.kind,
          by: e.by,
          text: e.text,
          refs: e.refs,
          conditional: /^If\b/.test(e.text),
          key: eventKey(id, at),
        };
      });
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.situationId.localeCompare(b.situationId));

export type SituationHandler = (event: SituationEvent) => Promise<void>;

export interface ReplayOptions {
  readonly data: ArbioDataSource;
  readonly situationIds: readonly string[];
  readonly clock: SimulatedClock;
  readonly handlers: Readonly<Record<string, SituationHandler>>;
  /** Keys of conditional ("If …") events that should happen in this run. */
  readonly enable?: readonly string[];
  /** Called between events; usually CaseService.tickAll. */
  readonly tick: () => Promise<unknown>;
  readonly tickEveryMinutes?: number;
  /** Optional hook at fixed instants (snapshots for assertions). */
  readonly checkpoints?: Readonly<Record<string, () => Promise<void>>>;
  readonly until?: Date;
}

export interface ReplayReport {
  readonly handled: readonly SituationEvent[];
  readonly skippedConditional: readonly SituationEvent[];
  readonly unmapped: readonly SituationEvent[];
}

export const replaySituations = async (opts: ReplayOptions): Promise<ReplayReport> => {
  const step = (opts.tickEveryMinutes ?? 5) * 60_000;
  const enabled = new Set(opts.enable ?? []);
  const checkpoints = Object.entries(opts.checkpoints ?? {})
    .map(([at, fn]) => ({ at: new Date(at), fn }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const handled: SituationEvent[] = [];
  const skipped: SituationEvent[] = [];
  const unmapped: SituationEvent[] = [];

  const advanceTo = async (target: Date) => {
    while (opts.clock.now().getTime() < target.getTime()) {
      const next = Math.min(opts.clock.now().getTime() + step, target.getTime());
      const due = checkpoints.filter(
        (c) => c.at.getTime() <= next && c.at.getTime() > opts.clock.now().getTime(),
      );
      for (const cp of due) {
        opts.clock.set(cp.at);
        await opts.tick();
        await cp.fn();
      }
      opts.clock.set(new Date(next));
      await opts.tick();
    }
  };

  for (const event of situationEvents(opts.data, opts.situationIds)) {
    await advanceTo(event.at);
    if (event.conditional && !enabled.has(event.key)) {
      skipped.push(event);
      continue;
    }
    const handler = opts.handlers[event.key];
    if (!handler) {
      unmapped.push(event);
      continue;
    }
    await handler(event);
    handled.push(event);
    await opts.tick();
  }
  if (opts.until) await advanceTo(opts.until);
  return { handled, skippedConditional: skipped, unmapped };
};
