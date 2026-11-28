import { expect } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import type { DecideContext } from '../src/core/context.js';
import type { Case } from '../src/domain/case.js';
import type { CommandInput } from '../src/domain/commands.js';
import type { Actor } from '../src/domain/common.js';
import type { DomainError } from '../src/domain/errors.js';
import type { CaseEvent } from '../src/domain/events.js';
import type { GuestCaseInputDraft } from '../src/domain/guest-case.js';
import { jobFromRecord } from '../src/jobs/job.js';
import { InMemoryJobPlan } from '../src/jobs/job-plan.js';
import { type CaseResult, CaseService } from '../src/service/case-service.js';
import { InMemoryEventStore } from '../src/service/event-store.js';
import { SequentialIdGenerator } from '../src/shared/ids.js';
import type { Result } from '../src/shared/result.js';
import { SimulatedClock } from '../src/shared/time.js';
import { packData, SNAPSHOT } from './helpers.js';

/** Actors as the API layer would build them after authentication. */
export const bot: Actor = { source: 'bot', botId: 'bipo' };
export const system: Actor = { source: 'system' };
export const lena: Actor = {
  source: 'staff',
  staffId: 'lena.hartmann',
  team: 'guest_comm_de_at',
  roles: [],
};
export const marek: Actor = {
  source: 'staff',
  staffId: 'marek.nowak',
  team: 'guest_comm_de_at',
  roles: [],
};
export const sophie: Actor = {
  source: 'staff',
  staffId: 'sophie.wendt',
  team: 'property_management_de',
  roles: [],
};
export const pmLeadBerlin: Actor = {
  source: 'staff',
  staffId: 'jonas.albrecht',
  team: 'property_management_de',
  roles: ['lead'],
};
export const katharina: Actor = {
  source: 'staff',
  staffId: 'katharina.gruber',
  team: 'property_management_at',
  roles: ['lead'],
};
export const priya: Actor = {
  source: 'staff',
  staffId: 'priya.menon',
  team: 'guest_experience',
  roles: [],
};
export const nadia: Actor = { source: 'staff', staffId: 'nadia.rossi', team: 'finops', roles: [] };
export const seniorManager: Actor = {
  source: 'staff',
  staffId: 'senior.manager',
  team: 'guest_experience',
  roles: ['senior'],
};
export const felix: Actor = {
  source: 'staff',
  staffId: 'felix.brandt',
  team: 'central_ops',
  roles: [],
};
export const guestOf = (reservationId: string): Actor => ({ source: 'guest', reservationId });

let extraction = 0;

/** A valid GuestCaseInput as the extraction step would send it. */
export const guestCase = (overrides: Partial<GuestCaseInputDraft> = {}): GuestCaseInputDraft => ({
  schemaVersion: 1,
  extractionId: `ext-${++extraction}`,
  conversationId: 'fe0122b6-b3de-4b19-aa88-2d79eaf3f62f',
  reservationId: 'rsv-3eeb36b503f1',
  reportedAt: '2026-11-28T07:48:00+01:00',
  language: 'en',
  category: 'heating_hot_water',
  title: 'No heating and no hot water, boiler shows F.28',
  summary:
    'Boiler shows F.28 since the night. Reset helped only for a while. 15 degrees, 2-year-old son.',
  suggestedPriority: 'high',
  symptoms: ['F.28 on boiler', 'radiators cold', 'no hot water'],
  selfHelpTried: ['boiler reset'],
  vulnerableGuests: true,
  confidence: 0.9,
  ...overrides,
});

export interface TestWorld {
  readonly service: CaseService;
  readonly clock: SimulatedClock;
  readonly plan: InMemoryJobPlan;
  readonly ids: SequentialIdGenerator;
  readonly store: InMemoryEventStore;
}

export const makeWorld = async (start: Date | string = SNAPSHOT): Promise<TestWorld> => {
  const data = await packData();
  const clock = new SimulatedClock(start);
  const ids = new SequentialIdGenerator();
  const plan = new InMemoryJobPlan(data.jobs(), clock);
  const store = new InMemoryEventStore();
  const service = new CaseService({
    store,
    data,
    jobPlan: plan,
    clock,
    ids,
    config: defaultConfig,
  });
  return { service, clock, plan, ids, store };
};

export const decideContext = async (start: Date | string = SNAPSHOT): Promise<DecideContext> => {
  const data = await packData();
  return {
    clock: new SimulatedClock(start),
    ids: new SequentialIdGenerator(),
    data,
    jobs: data.jobs().map(jobFromRecord),
    config: defaultConfig,
  };
};

/** Unwraps a Result in tests with a readable failure. */
export const must = <T>(result: Result<T, DomainError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

export const mustFail = <T>(result: Result<T, DomainError>): DomainError => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected a domain error');
  return result.error;
};

export const run = async (world: TestWorld, command: CommandInput): Promise<CaseResult> =>
  must(await world.service.execute(command));

export const policyEvents = (events: readonly CaseEvent[]) =>
  events.filter(
    (e): e is Extract<CaseEvent, { type: 'PolicyEvaluated' }> => e.type === 'PolicyEvaluated',
  );

export const lastPolicy = (events: readonly CaseEvent[]) => policyEvents(events).at(-1)?.payload;

export const openAnna = async (
  world: TestWorld,
  overrides: Partial<GuestCaseInputDraft> = {},
): Promise<Case> => must(await world.service.openFromGuestCase(guestCase(overrides), bot)).case;
