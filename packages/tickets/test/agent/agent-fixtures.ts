import { expect } from 'vitest';
import type { PlannerInput, PlannerTrigger } from '../../src/agent/planner.js';
import { defaultConfig } from '../../src/config/index.js';
import type { ArbioDataSource } from '../../src/data/source.js';
import type { Case } from '../../src/domain/case.js';
import type { IntentDraft, IntentKind } from '../../src/domain/intent.js';
import { IntentSchema } from '../../src/domain/intent.js';
import { type IdGenerator, SequentialIdGenerator } from '../../src/shared/ids.js';
import type { TestWorld } from '../fixtures.js';

let intentSeq = 0;

export const intent = (
  kind: IntentKind,
  reservationId: string,
  overrides: Partial<IntentDraft> = {},
) =>
  IntentSchema.parse({
    schemaVersion: 1,
    intentId: `int-${++intentSeq}`,
    kind,
    channel: 'chat',
    botId: 'bipo',
    reservationId,
    occurredAt: '2026-11-28T09:00:00.000Z',
    confidence: 0.8,
    ...overrides,
  });

export const plannerInput = async (
  world: TestWorld,
  opts: {
    now?: Date;
    tickets?: readonly Case[];
    trigger?: PlannerTrigger;
    ids?: IdGenerator;
  } = {},
): Promise<PlannerInput> => ({
  trigger: opts.trigger ?? { kind: 'detector_sweep' },
  tickets: opts.tickets ?? (await world.service.list()),
  data: world.service.data,
  jobs: world.plan.snapshot(),
  config: defaultConfig,
  now: opts.now ?? world.clock.now(),
  // Shared with the service by default, so proposal ids never collide on a ticket.
  ids: opts.ids ?? world.ids,
});

export const freshIds = (): IdGenerator => new SequentialIdGenerator();

/** Every access code in the pack plus the key box / door codes from unit notes and knowledge. */
export const knownCodes = (data: ArbioDataSource): string[] => {
  const codes = new Set(['2580', '1937', '4471', '8124']);
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      for (const c of data.accessCodesForReservation(r.resourceId)) codes.add(c.code);
    }
  }
  return [...codes];
};

export const expectNoCodes = (value: unknown, data: ArbioDataSource): void => {
  const text = JSON.stringify(value);
  for (const code of knownCodes(data)) {
    expect(text, `leaks code ${code}`).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
  }
};
