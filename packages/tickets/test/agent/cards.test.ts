import { describe, expect, it } from 'vitest';
import { actionCardId, buildDecisionCards, decisionToCommands } from '../../src/agent/cards.js';
import { mapIntent } from '../../src/agent/intents.js';
import { relocationProposal } from '../../src/agent/repair-proposals.js';
import { runDecision } from '../../src/agent/run-decision.js';
import { defaultConfig } from '../../src/config/index.js';
import type { Decision, DecisionCard } from '../../src/domain/agent.js';
import { DecisionCardSchema } from '../../src/domain/agent.js';
import type { Case } from '../../src/domain/case.js';
import type { StaffActor } from '../../src/domain/common.js';
import type { ActionType } from '../../src/domain/enums.js';
import { assessPriority } from '../../src/priority/assess.js';
import {
  bot,
  guestCase,
  lena,
  makeWorld,
  must,
  nadia,
  openAnna,
  priya,
  run,
  seniorManager,
  sophie,
  type TestWorld,
} from '../fixtures.js';
import {
  ANNA,
  ARJUN,
  expectNoPersonalData,
  openGuestRepair,
  TOP12,
} from '../priority/lane-b-fixtures.js';
import { expectNoCodes, intent, plannerInput } from './agent-fixtures.js';

const staff = (a: typeof lena): StaffActor => {
  if (a.source !== 'staff') throw new Error('staff only');
  return a;
};
const LENA = staff(lena);
const PRIYA = staff(priya);
const SOPHIE = staff(sophie);
const NADIA = staff(nadia);
const SENIOR = staff(seniorManager);

let decisionSeq = 0;
const decide = (card: DecisionCard, by: StaffActor, patch: Partial<Decision> = {}): Decision => ({
  id: `dec-${(++decisionSeq).toString(16).padStart(12, '0')}`,
  cardId: card.id,
  ticketId: card.ticketId,
  subject: card.subject,
  outcome: 'confirm',
  optionId: null,
  edits: [],
  reason: null,
  actionType: null,
  correction: null,
  decidedBy: by.staffId,
  decidedAt: '2026-11-28T09:30:00.000Z',
  ...patch,
});

interface Setup {
  world: TestWorld;
  anna: Case;
  repair: Case;
  ids: Record<'gx' | 'move' | 'tech' | 'big' | 'auto', string>;
}

/** Anna (urgent, Berlin) with five actions by the bot; Arjun (Vienna) with a move proposal. */
const setup = async (): Promise<Setup> => {
  const world = await makeWorld();
  const anna = await openAnna(world);
  const name = world.service.data.reservation(ANNA)?.guest.fullName ?? 'X';
  const propose = async (
    actionType: ActionType,
    params: Record<string, string | number | boolean | null>,
    amountEur: number | undefined,
    reason: string,
  ) => {
    const r = await run(world, {
      type: 'ProposeAction',
      caseId: anna.id,
      actor: bot,
      actionType,
      params,
      ...(amountEur !== undefined ? { amountEur } : {}),
      reason,
    });
    return r.case.actions.at(-1)?.id ?? '';
  };
  const gx = await propose(
    'offer_compensation',
    { reservationId: ANNA, nights: 2, nightlyRate: 118, severity: 'severe' },
    236,
    '2 cold nights',
  );
  const move = await propose(
    'relocate_guest',
    { reservationId: ANNA },
    undefined,
    `${name} asked to move; key box code 2580; call +49 170 1234567`,
  );
  const tech = await propose(
    'book_technician',
    { visitAt: '2026-11-28T13:00:00.000Z' },
    200,
    'Boiler F.28',
  );
  const big = await propose('offer_compensation', { reservationId: ANNA }, 800, 'Very bad case');
  const auto = await propose('share_self_help_tip', {}, undefined, 'Reset the boiler');

  const arjunRepair = await openGuestRepair(world, { reservationId: ARJUN });
  const now = world.clock.now();
  const assessment = assessPriority(arjunRepair, world.service.data, now);
  await run(world, {
    type: 'ApplyPriorityAssessment',
    caseId: arjunRepair.id,
    actor: { source: 'system' },
    assessment,
  });
  const lowered = (await world.service.get(arjunRepair.id)) as Case;
  const proposal = relocationProposal({
    ticket: lowered,
    assessment,
    data: world.service.data,
    now,
    ids: world.ids,
    config: defaultConfig,
    trigger: { kind: 'guest_case', ref: 'x' },
  });
  if (!proposal) throw new Error('expected a relocation proposal');
  await run(world, { type: 'RecordProposal', caseId: arjunRepair.id, actor: bot, proposal });
  return {
    world,
    anna: (await world.service.get(anna.id)) as Case,
    repair: (await world.service.get(arjunRepair.id)) as Case,
    ids: { gx, move, tech, big, auto },
  };
};

const cardsFor = async (s: Setup, viewer: StaffActor) =>
  buildDecisionCards({
    tickets: await s.world.service.list(),
    viewer,
    data: s.world.service.data,
    now: s.world.clock.now(),
  });

const ctxFor = async (s: Setup, actor: StaffActor) => ({
  tickets: await s.world.service.list(),
  actor,
  ids: s.world.ids,
  now: s.world.clock.now(),
});

const subjectIds = (cards: readonly DecisionCard[]) =>
  cards.map((c) => (c.subject.kind === 'action' ? c.subject.actionId : c.subject.proposalId));

describe('decision cards: what this person may decide, most urgent first', () => {
  it('filters by team and role (approvalCoverage) and never shows safe_auto actions', async () => {
    const s = await setup();
    const proposalId = s.repair.proposals[0]?.id ?? '';
    expect(subjectIds(await cardsFor(s, LENA))).toEqual([s.ids.move, proposalId]);
    // Guest Experience may decide everything Guest Communication may decide.
    expect(subjectIds(await cardsFor(s, PRIYA))).toEqual([s.ids.gx, s.ids.move, proposalId]);
    expect(subjectIds(await cardsFor(s, SOPHIE))).toEqual([s.ids.tech]);
    expect(subjectIds(await cardsFor(s, NADIA))).toEqual([s.ids.big]);
    expect(subjectIds(await cardsFor(s, SENIOR))).toContain(s.ids.big);
    for (const viewer of [LENA, PRIYA, SOPHIE, NADIA, SENIOR]) {
      expect(subjectIds(await cardsFor(s, viewer))).not.toContain(s.ids.auto);
    }
    // FinOps gave its half of the two-person approval: the card moves on to the senior only.
    await run(s.world, {
      type: 'ApproveAction',
      caseId: s.anna.id,
      actor: nadia,
      actionId: s.ids.big,
    });
    expect(subjectIds(await cardsFor(s, NADIA))).toEqual([]);
    expect(subjectIds(await cardsFor(s, SENIOR))).toContain(s.ids.big);
  });

  it('a card has everything to read and confirm, and no personal data or codes', async () => {
    const s = await setup();
    const [move, proposal] = await cardsFor(s, LENA);
    if (!move || !proposal) throw new Error('missing cards');
    expect(DecisionCardSchema.parse(move)).toEqual(move);
    expect(move).toMatchObject({
      id: actionCardId(s.ids.move),
      title: 'Move the guest · Lindenhof Loft 31',
      priority: 'urgent',
      requiredApprover: { kind: 'team', team: 'guest_comm_de_at' },
      recommended: { id: 'approve', tier: 'one_tap' },
      alternatives: [{ id: 'reject' }],
      deadline: s.anna.dueAt,
      buildingId: 'bld-650cdd7b0c00',
    });
    expect(move.summary.split('\n')).toHaveLength(2);
    expect(move.reasons[0]).toMatchObject({
      code: 'proposed',
      sources: [{ file: 'event', id: s.ids.move }],
    });
    expect(move.reasons[0]?.text).toBe(
      'the guest asked to move; key box code [code]; call [phone]',
    );
    expect(move.consequences).toContain(
      'Hold the unit before telling the guest; one option; any downgrade said clearly (HOW_WE_WORK §10.4–10.5).',
    );
    expect(proposal).toMatchObject({
      subject: { kind: 'proposal' },
      priority: 'low',
      requiredApprover: { kind: 'team', team: 'guest_comm_de_at' },
      recommended: { id: 'recommended', label: 'Move the guest', tier: 'one_tap' },
      alternatives: [{ id: 'repair_in_place' }],
    });
    expect(proposal.reasons.map((r) => r.code)[0]).toBe('free_unit_same_building');
    expect(proposal.consequences[0]).toContain('Approver: guest_comm_de_at');
    for (const viewer of [LENA, PRIYA, SOPHIE, NADIA]) {
      const cards = await cardsFor(s, viewer);
      expectNoPersonalData(cards, s.world.service.data);
      expectNoCodes(cards, s.world.service.data);
    }
  });
});

describe('decisions: RecordDecision first, then the core commands', () => {
  it('confirm an action card → ApproveAction; the decision carries the action type for learning', async () => {
    const s = await setup();
    const card = (await cardsFor(s, LENA))[0] as DecisionCard;
    const r = must(
      await runDecision(s.world.service, decide(card, LENA), card, await ctxFor(s, LENA)),
    );
    expect(r.commands.map((c) => c.type)).toEqual(['RecordDecision', 'ApproveAction']);
    expect(r.events.map((e) => e.type)).toEqual([
      'DecisionRecorded',
      'PolicyEvaluated',
      'ActionApprovalAdded',
      'ActionApproved',
    ]);
    const recorded = r.events[0];
    expect(recorded?.type === 'DecisionRecorded' && recorded.payload.decision).toMatchObject({
      actionType: 'relocate_guest',
      correction: null,
      decidedBy: 'lena.hartmann',
    });
    expect(r.events.every((e) => e.actorId === 'lena.hartmann')).toBe(true);
    expect(subjectIds(await cardsFor(s, LENA))).not.toContain(s.ids.move);
  });

  it('the core still enforces authority: Guest Communication confirming a Guest Experience card is denied', async () => {
    const s = await setup();
    const card = (await cardsFor(s, PRIYA)).find(
      (c) => c.id === actionCardId(s.ids.gx),
    ) as DecisionCard;
    const r = must(
      await runDecision(s.world.service, decide(card, LENA), card, await ctxFor(s, LENA)),
    );
    const denial = r.events.find((e) => e.type === 'PolicyEvaluated');
    expect(denial?.type === 'PolicyEvaluated' && denial.payload).toMatchObject({
      subject: 'approve_action',
      allowed: false,
      rule: 'outside_team_authority',
    });
    const anna = (await s.world.service.get(s.anna.id)) as Case;
    expect(anna.actions.find((a) => a.id === s.ids.gx)?.state).toBe('proposed');
  });

  it('edit the amount → ApproveAction with amountEur; the correction becomes a compensation share', async () => {
    const s = await setup();
    const card = (await cardsFor(s, PRIYA)).find(
      (c) => c.id === actionCardId(s.ids.gx),
    ) as DecisionCard;
    const decision = decide(card, PRIYA, {
      outcome: 'edit',
      edits: [{ path: 'amountEur', from: 236, to: 118 }],
      reason: 'One night was fine',
    });
    const commands = must(decisionToCommands(decision, card, await ctxFor(s, PRIYA)));
    expect(commands[1]).toMatchObject({
      type: 'ApproveAction',
      actionId: s.ids.gx,
      amountEur: 118,
    });
    const recorded = commands[0]?.type === 'RecordDecision' ? commands[0].decision : null;
    expect(recorded).toMatchObject({
      actionType: 'offer_compensation',
      correction: 'compensation_share:severe',
      edits: [
        { path: 'amountEur', from: 236, to: 118 },
        { path: 'share', from: 1, to: 0.5 },
      ],
    });
    const r = must(await runDecision(s.world.service, decision, card, await ctxFor(s, PRIYA)));
    const approved = r.events.find((e) => e.type === 'ActionApproved');
    expect(approved?.type === 'ActionApproved' && approved.payload.amount).toEqual({
      amount: 118,
      currency: 'EUR',
    });
  });

  it('reject → RejectAction with the reason; editing params re-proposes the action', async () => {
    const s = await setup();
    const tech = (await cardsFor(s, SOPHIE))[0] as DecisionCard;
    const rejected = must(
      await runDecision(
        s.world.service,
        decide(tech, SOPHIE, { outcome: 'reject', reason: 'Our own technician goes' }),
        tech,
        await ctxFor(s, SOPHIE),
      ),
    );
    expect(rejected.commands.map((c) => c.type)).toEqual(['RecordDecision', 'RejectAction']);
    const anna = (await s.world.service.get(s.anna.id)) as Case;
    expect(anna.actions.find((a) => a.id === s.ids.tech)?.rejectedReason).toBe(
      'Our own technician goes',
    );
    expect(anna.decisions.at(-1)?.correction).toBe('rejected');

    const move = (await cardsFor(s, LENA))[0] as DecisionCard;
    const edited = must(
      await runDecision(
        s.world.service,
        decide(move, LENA, {
          outcome: 'edit',
          edits: [{ path: 'params.toUnitId', from: null, to: 'unt-6afae923ccc8' }],
        }),
        move,
        await ctxFor(s, LENA),
      ),
    );
    expect(edited.commands.map((c) => c.type)).toEqual([
      'RecordDecision',
      'RejectAction',
      'ProposeAction',
      'ApproveAction',
    ]);
    const after = (await s.world.service.get(s.anna.id)) as Case;
    const moved = after.actions.at(-1);
    expect(moved).toMatchObject({
      type: 'relocate_guest',
      state: 'approved',
      params: { toUnitId: 'unt-6afae923ccc8' },
    });
    expect(after.decisions.at(-1)?.correction).toBe('toUnitId');
  });

  it('confirm a proposal → its steps; the move is approved before the guest is told', async () => {
    const s = await setup();
    const card = (await cardsFor(s, LENA))[1] as DecisionCard;
    const r = must(
      await runDecision(s.world.service, decide(card, LENA), card, await ctxFor(s, LENA)),
    );
    expect(r.commands.map((c) => c.type)).toEqual([
      'RecordDecision',
      'ProposeAction',
      'ApproveAction',
      'RecordGuestNotified',
    ]);
    const repair = (await s.world.service.get(s.repair.id)) as Case;
    expect(repair.actions[0]).toMatchObject({
      type: 'relocate_guest',
      tier: 'one_tap',
      state: 'approved',
      params: { reservationId: ARJUN, toUnitId: TOP12, holdBeforeTelling: true },
    });
    expect(repair.guestNotices.at(-1)).toMatchObject({
      kind: 'offer',
      templateKey: 'bookingChange',
    });
    expect(subjectIds(await cardsFor(s, LENA))).not.toContain(
      card.subject.kind === 'proposal' ? card.subject.proposalId : '',
    );
  });

  it('choose an alternative and edit a proposal step (amount → share correction)', async () => {
    const s = await setup();
    const card = (await cardsFor(s, LENA))[1] as DecisionCard;
    const alt = must(
      decisionToCommands(
        decide(card, LENA, { outcome: 'choose_alternative', optionId: 'repair_in_place' }),
        card,
        await ctxFor(s, LENA),
      ),
    );
    expect(alt.map((c) => c.type)).toEqual(['RecordDecision', 'OpenSubticket']);
    expect(alt[0]?.type === 'RecordDecision' && alt[0].decision.correction).toBe(
      'alternative:repair_in_place',
    );
    expect(alt[1]).toMatchObject({
      subticket: { kind: 'organise_technician', owningTeam: 'property_management_at' },
    });

    const comp = must(
      mapIntent(
        intent('guest_requests_compensation', ANNA, { ticketId: s.anna.id }),
        await plannerInput(s.world),
      ),
    );
    // Anna's case has no impact facts: Guest Experience decides (a subticket, no amount).
    expect(comp.steps[0]).toMatchObject({
      kind: 'open_subticket',
      subticket: { kind: 'decide_compensation', owningTeam: 'guest_experience' },
    });
    const withImpact = await makeWorld();
    const annaImpact = must(
      await withImpact.service.openFromGuestCase(
        guestCase({ impact: { nightsAffected: 1, severity: 'severe' } }),
        bot,
      ),
    ).case;
    const p = must(
      mapIntent(
        intent('guest_requests_compensation', ANNA, { ticketId: annaImpact.id }),
        await plannerInput(withImpact),
      ),
    );
    await run(withImpact, {
      type: 'RecordProposal',
      caseId: annaImpact.id,
      actor: bot,
      proposal: p,
    });
    const forGc = buildDecisionCards({
      tickets: await withImpact.service.list(),
      viewer: LENA,
      data: withImpact.service.data,
      now: withImpact.clock.now(),
    });
    // 118 EUR is above Guest Communication's limit: only Guest Experience sees the card.
    expect(forGc.filter((c) => c.subject.kind === 'proposal')).toEqual([]);
    const compCard = buildDecisionCards({
      tickets: await withImpact.service.list(),
      viewer: PRIYA,
      data: withImpact.service.data,
      now: withImpact.clock.now(),
    }).find((c) => c.subject.kind === 'proposal') as DecisionCard;
    expect(compCard.requiredApprover).toEqual({ kind: 'team', team: 'guest_experience' });
    const gxCtx = {
      tickets: await withImpact.service.list(),
      actor: PRIYA,
      ids: withImpact.ids,
      now: withImpact.clock.now(),
    };
    const editedRun = must(
      await runDecision(
        withImpact.service,
        decide(compCard, PRIYA, {
          outcome: 'edit',
          edits: [{ path: 'steps.0.amountEur', from: 118, to: 59 }],
        }),
        compCard,
        gxCtx,
      ),
    );
    expect(editedRun.commands.map((c) => c.type)).toEqual([
      'RecordDecision',
      'ProposeAction',
      'ApproveAction',
    ]);
    const decided = editedRun.events[0];
    expect(decided?.type === 'DecisionRecorded' && decided.payload.decision.correction).toBe(
      'compensation_share:severe',
    );
    const after = (await withImpact.service.get(annaImpact.id)) as Case;
    expect(after.actions[0]).toMatchObject({
      amount: { amount: 59 },
      state: 'approved',
      requiredApprover: { kind: 'team', team: 'guest_comm_de_at' },
    });
  });

  it('typed errors: wrong card, unknown option, stale or invalid edits', async () => {
    const s = await setup();
    const [move, proposal] = (await cardsFor(s, LENA)) as DecisionCard[];
    if (!move || !proposal) throw new Error('missing');
    const ctx = await ctxFor(s, LENA);
    const code = (r: ReturnType<typeof decisionToCommands>) => (r.ok ? 'ok' : r.error.code);
    expect(code(decisionToCommands(decide(move, LENA), proposal, ctx))).toBe('INVALID_DECISION');
    expect(
      code(
        decisionToCommands(
          decide(move, LENA, { outcome: 'choose_alternative', optionId: 'x' }),
          move,
          ctx,
        ),
      ),
    ).toBe('INVALID_DECISION');
    expect(
      code(
        decisionToCommands(
          decide(move, LENA, {
            outcome: 'edit',
            edits: [{ path: 'tier', from: 'one_tap', to: 'safe_auto' }],
          }),
          move,
          ctx,
        ),
      ),
    ).toBe('INVALID_DECISION');
    expect(
      code(
        decisionToCommands(
          decide(proposal, LENA, {
            outcome: 'edit',
            edits: [{ path: 'steps.0.actionType', from: 'relocate_guest', to: 'free_money' }],
          }),
          proposal,
          ctx,
        ),
      ),
    ).toBe('INVALID_DECISION');
    expect(
      code(
        decisionToCommands(
          decide(proposal, LENA, {
            outcome: 'edit',
            edits: [{ path: 'steps.0.params.toUnitId', from: 'unt-000000000000', to: TOP12 }],
          }),
          proposal,
          ctx,
        ),
      ),
    ).toBe('INVALID_DECISION');
    expect(code(decisionToCommands(decide(move, LENA), move, { ...ctx, tickets: [] }))).toBe(
      'UNKNOWN_TICKET',
    );
  });
});
