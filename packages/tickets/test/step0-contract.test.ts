import { describe, expect, it } from 'vitest';
import { validatePlannerOutput } from '../src/agent/planner.js';
import { replay } from '../src/core/evolve.js';
import { actorTypeOf } from '../src/domain/enums.js';
import * as api from '../src/index.js';
import { bot, guestCase, lena, makeWorld, must, openAnna, run } from './fixtures.js';

/** Step-0 contract: shapes other lanes build on. */
describe('step 0 shared foundation', () => {
  it('exports the frozen surface', () => {
    for (const name of [
      'CaseEventSchema',
      'CommandSchema',
      'DomainEventSchema',
      'LearningEventSchema',
      'ProposalSchema',
      'DecisionCardSchema',
      'DecisionSchema',
      'IntentSchema',
      'ExternalEventInputSchema',
      'PriorityAssessmentSchema',
      'OccupancyChangeSchema',
      'BuildingViewSchema',
      'NextActorSchema',
      'ChildRefSchema',
      'RuleSuggestionSchema',
      'AutonomyStatSchema',
      'PolicyVersionSchema',
      'assessPriority',
      'buildBuildingView',
      'createRulePlanner',
      'mapIntent',
      'buildDecisionCards',
      'decisionToCommands',
      'decideLearning',
      'applyPolicy',
      'InMemoryLearningStore',
    ]) {
      expect(api, name).toHaveProperty(name);
    }
  });

  it('every event carries the audit envelope (session, MFA, approver)', async () => {
    const world = await makeWorld();
    const staff = { ...lena, sessionId: 'ses-1', mfaVerified: true } as const;
    const c = await openAnna(world);
    const r = await run(world, { type: 'AddInternalNote', caseId: c.id, actor: staff, text: 'hi' });
    expect(r.events[0]).toMatchObject({
      source: 'staff',
      actorId: 'lena.hartmann',
      sessionId: 'ses-1',
      mfaVerified: true,
      approvedBy: null,
    });
    const history = await world.service.history(c.id);
    expect(history[0]).toMatchObject({ source: 'bot', sessionId: null, mfaVerified: false });
    expect(actorTypeOf('bot')).toBe('agent');
    expect(actorTypeOf('external_party')).toBe('external');
  });

  it('cases are root tickets with derived tree fields; subtickets have an owner and a lifecycle', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    expect(c.ticketKind).toBe('case');
    expect(c.nextActor).toMatchObject({ kind: 'team', id: 'guest_comm_de_at', ticketId: c.id });
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'property_management_de',
        description: 'Get a technician',
      },
    });
    const sub = added.case.subtickets[0];
    expect(sub).toMatchObject({
      ticketKind: 'subticket',
      parentId: c.id,
      owningTeam: 'property_management_de',
      assignee: null,
      status: 'open',
    });
    expect(added.case.children.map((ch) => ch.id)).toEqual([sub?.id]);
    expect(added.case.blockingChild?.id).toBe(sub?.id);
    expect(replay(await world.service.history(c.id))).toEqual(added.case);
  });

  it('ApplyPriorityAssessment lowers priority with reasons (system only), RecordProposal / RecordDecision are events', async () => {
    const world = await makeWorld();
    const c = must(
      await world.service.openFromGuestCase(
        guestCase({ category: 'equipment', vulnerableGuests: false, suggestedPriority: 'high' }),
        bot,
      ),
    ).case;
    const assessment = {
      ticketId: c.id,
      priority: 'low' as const,
      previousPriority: 'high' as const,
      assessedAt: '2026-11-28T09:00:00.000Z',
      relocation: null,
      reasons: [
        {
          code: 'free_unit_same_building',
          text: 'A suitable flat in the same building is free',
          sources: [],
        },
      ],
    };
    const byBot = await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: c.id,
      actor: bot,
      assessment,
    });
    expect(byBot.case.priority).toBe('high');
    const applied = await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: c.id,
      actor: { source: 'system' },
      assessment,
    });
    expect(applied.case.priority).toBe('low');
    const changed = applied.events.find((e) => e.type === 'PriorityChanged');
    expect(changed?.type === 'PriorityChanged' && changed.payload.reasons).toEqual([
      'A suitable flat in the same building is free',
    ]);

    const proposal = {
      id: 'pro-000000000001',
      createdAt: '2026-11-28T09:00:00.000Z',
      plannerId: 'rules@1',
      trigger: { kind: 'tick' as const, ref: 't' },
      ticketId: c.id,
      title: 'Tip',
      summary: 'Share heater tip',
      alternatives: [],
      reasons: [],
      sources: [],
      confidence: null,
      steps: [
        {
          kind: 'propose_action' as const,
          ticketId: c.id,
          actionType: 'share_self_help_tip' as const,
          amountEur: null,
          params: {},
          reason: 'heater',
        },
      ],
    };
    const recorded = await run(world, {
      type: 'RecordProposal',
      caseId: c.id,
      actor: bot,
      proposal,
    });
    expect(recorded.case.proposals).toHaveLength(1);
    const decision = {
      id: 'dec-000000000001',
      cardId: 'card-1',
      ticketId: c.id,
      subject: { kind: 'proposal' as const, proposalId: proposal.id },
      outcome: 'confirm' as const,
      optionId: null,
      edits: [],
      reason: null,
      actionType: 'share_self_help_tip' as const,
      correction: null,
      decidedBy: 'lena.hartmann',
      decidedAt: '2026-11-28T09:01:00.000Z',
    };
    const impostor = await run(world, {
      type: 'RecordDecision',
      caseId: c.id,
      actor: { source: 'staff', staffId: 'someone.else', team: 'guest_comm_de_at', roles: [] },
      decision,
    });
    expect(impostor.case.decisions).toHaveLength(0);
    const decided = await run(world, {
      type: 'RecordDecision',
      caseId: c.id,
      actor: lena,
      decision,
    });
    expect(decided.case.decisions).toHaveLength(1);
  });

  it('ownership commands are implemented (lane A): a claim makes the claimer the next actor', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const r = await world.service.execute({
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
    });
    expect(r.ok && r.value.case.assignee).toBe('lena.hartmann');
    expect(r.ok && r.value.case.nextActor).toMatchObject({ kind: 'person', id: 'lena.hartmann' });
  });

  it('validates untrusted planner output', () => {
    expect(validatePlannerOutput([{ id: 'x' }]).ok).toBe(false);
    expect(validatePlannerOutput([]).ok).toBe(true);
  });
});
