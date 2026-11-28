import { describe, expect, it } from 'vitest';
import * as api from '../../src/index.js';
import {
  buildDecisionCards,
  type Case,
  createRulePlanner,
  type DecisionCard,
  defaultConfig,
  GuestCaseInputSchema,
  InMemoryLearningStore,
  LearningService,
  type PlannerInput,
  runDecision,
  SequentialIdGenerator,
  SimulatedClock,
  type StaffActor,
} from '../../src/index.js';
import { bot, guestCase, lena, makeWorld, must, pmLeadBerlin, priya, system } from '../fixtures.js';

const PRIYA = priya as StaffActor;
const LENA = lena as StaffActor;

describe('the agent loop end to end: propose → read and confirm → learn → versioned policy', () => {
  it('three identical amount corrections by Guest Experience become a rule a lead approves', async () => {
    const world = await makeWorld();
    const planner = createRulePlanner();
    const learning = new LearningService({
      store: new InMemoryLearningStore(),
      clock: world.clock,
      ids: world.ids,
      config: defaultConfig,
    });
    const input = async (
      g: ReturnType<typeof GuestCaseInputSchema.parse>,
      ticketId: string,
      config = defaultConfig,
    ): Promise<PlannerInput> => ({
      trigger: { kind: 'guest_case', guestCase: g, ticketId },
      tickets: await world.service.list(),
      data: world.service.data,
      jobs: world.plan.snapshot(),
      config,
      now: world.clock.now(),
      ids: world.ids,
    });

    for (let i = 0; i < 3; i++) {
      const g = GuestCaseInputSchema.parse(
        guestCase({
          impact: { nightsAffected: 2, severity: 'severe' },
          guestRequests: [{ kind: 'compensation' }],
        }),
      );
      const opened = must(await world.service.openFromGuestCase(g, bot)).case;
      for (const proposal of await planner.plan(await input(g, opened.id))) {
        must(
          await world.service.execute({
            type: 'RecordProposal',
            caseId: opened.id,
            actor: bot,
            proposal,
          }),
        );
      }
      const ticket = (await world.service.get(opened.id)) as Case;
      const card = buildDecisionCards({
        tickets: [ticket],
        viewer: PRIYA,
        data: world.service.data,
        now: world.clock.now(),
      }).find((c) => c.title === 'Guest asks for compensation') as DecisionCard;
      // 236 EUR needs Guest Experience: Guest Communication never sees this card.
      expect(
        buildDecisionCards({
          tickets: [ticket],
          viewer: LENA,
          data: world.service.data,
          now: world.clock.now(),
        }).map((c) => c.id),
      ).not.toContain(card.id);
      const decision = {
        id: world.ids.next('dec'),
        cardId: card.id,
        ticketId: ticket.id,
        subject: card.subject,
        outcome: 'edit' as const,
        optionId: null,
        edits: [{ path: 'steps.0.amountEur', from: 236, to: 118 }],
        reason: 'Half the nightly rate for a cold night',
        actionType: null,
        correction: null,
        decidedBy: 'priya.menon',
        decidedAt: world.clock.now().toISOString(),
      };
      must(
        await runDecision(world.service, decision, card, {
          tickets: await world.service.list(),
          actor: PRIYA,
          ids: world.ids,
          now: world.clock.now(),
        }),
      );
      // The system copies every recorded decision into the policy stream.
      for (const d of ((await world.service.get(ticket.id)) as Case).decisions) {
        must(await learning.execute({ type: 'ObserveDecision', actor: system, decision: d }));
      }
    }

    const state = await learning.state();
    expect(state.stats).toEqual([
      expect.objectContaining({
        actionType: 'offer_compensation',
        proposals: 3,
        edited: 3,
        acceptanceRate: 0,
      }),
    ]);
    const [suggestion] = state.suggestions;
    expect(suggestion).toMatchObject({
      status: 'pending',
      occurrences: 3,
      proposedChange: { kind: 'compensation_share', severity: 'severe', share: 0.5 },
    });
    must(
      await learning.execute({
        type: 'ApproveRuleSuggestion',
        actor: pmLeadBerlin,
        suggestionId: suggestion?.id ?? '',
      }),
    );

    // Version 1 of the policy: the planner now suggests half the nightly rate per night.
    const policy = await learning.policy();
    const g = GuestCaseInputSchema.parse(
      guestCase({
        impact: { nightsAffected: 2, severity: 'severe' },
        guestRequests: [{ kind: 'compensation' }],
      }),
    );
    const opened = must(await world.service.openFromGuestCase(g, bot)).case;
    const next = await planner.plan(await input(g, opened.id, policy));
    const comp = next.find((p) => p.title === 'Guest asks for compensation');
    expect(comp?.steps[0]).toMatchObject({ actionType: 'offer_compensation', amountEur: 118 });
  });

  it('the lane-B surface is exported from the package', () => {
    for (const name of [
      'assessPriority',
      'applyOccupancyChanges',
      'reassessOnOccupancyChange',
      'findRelocationOptions',
      'syntheticReservationId',
      'validateOccupancyChange',
      'buildBuildingView',
      'listBuildingViews',
      'mapIntent',
      'intentFactCommands',
      'bindNewTicket',
      'createRulePlanner',
      'guardPlanner',
      'buildDecisionCards',
      'decisionToCommands',
      'runDecision',
      'stepsToCommands',
      'decideLearning',
      'applyPolicy',
      'defaultOwnerFor',
      'LearningService',
      'redactText',
    ]) {
      expect(api, name).toHaveProperty(name);
    }
    expect(new SequentialIdGenerator()).toBeDefined();
    expect(new SimulatedClock('2026-11-28T09:00:00Z').now().toISOString()).toBe(
      '2026-11-28T09:00:00.000Z',
    );
  });
});
