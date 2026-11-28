import { describe, expect, it } from 'vitest';
import { buildDecisionCards, decisionToCommands } from '../../src/agent/cards.js';
import { mapIntent } from '../../src/agent/intents.js';
import type { Case } from '../../src/domain/case.js';
import type { StaffActor } from '../../src/domain/common.js';
import { bot, lena, makeWorld, must, mustFail, openAnna, run } from '../fixtures.js';
import { intent, plannerInput } from './agent-fixtures.js';

const ANNA = 'rsv-3eeb36b503f1';
const SARAH = 'rsv-03585cf0370c';
const LENA = lena as StaffActor;

/** Anna's ticket with a recorded backup-code proposal and Lena's card for it. */
const setup = async () => {
  const world = await makeWorld();
  const c = await openAnna(world, { category: 'access', title: 'Cannot get in' });
  const i = intent('guest_needs_backup_access', ANNA, { ticketId: c.id });
  const proposal = must(
    mapIntent(i, await plannerInput(world, { trigger: { kind: 'intent', intent: i } })),
  );
  await run(world, { type: 'RecordProposal', caseId: c.id, actor: bot, proposal });
  const tickets = await world.service.list();
  const card = buildDecisionCards({
    tickets,
    viewer: LENA,
    data: world.service.data,
    now: world.clock.now(),
  }).find((k) => k.ticketId === c.id);
  if (!card) throw new Error('no card');
  return { world, c, tickets, card };
};

const decision = (
  card: Awaited<ReturnType<typeof setup>>['card'],
  path: string,
  from: unknown,
  to: unknown,
) => ({
  id: 'dec-1',
  cardId: card.id,
  ticketId: card.ticketId,
  subject: card.subject,
  outcome: 'edit' as const,
  optionId: null,
  edits: [{ path, from: from as string, to: to as string }],
  reason: null,
  actionType: null,
  correction: null,
  decidedBy: 'lena.hartmann',
  decidedAt: '2026-11-28T09:00:00.000Z',
});

describe('a decision cannot retarget a card to another guest (review finding 2)', () => {
  it('editing reservationId, actionType, ticketId or kind is refused', async () => {
    const { world, tickets, card } = await setup();
    const ctx = { tickets, actor: LENA, ids: world.ids, now: world.clock.now() };
    for (const [path, from, to] of [
      ['steps.0.params.reservationId', ANNA, SARAH],
      ['steps.0.actionType', 'release_backup_code', 'remote_unlock'],
      ['steps.0.ticketId', card.ticketId, 'cas-ffffffffffff'],
      ['steps.0.kind', 'propose_action', 'guest_message'],
    ] as const) {
      const r = decisionToCommands(decision(card, path, from, to), card, ctx);
      expect(mustFail(r).code, path).toBe('INVALID_DECISION');
    }
  });

  it('the core refuses an action for a reservation that is not on the case', async () => {
    const { world, c } = await setup();
    const r = await world.service.execute({
      type: 'ProposeAction',
      caseId: c.id,
      actor: lena,
      actionType: 'release_backup_code',
      params: { reservationId: SARAH },
      reason: 'Wrong guest',
    });
    expect(mustFail(r).code).toBe('RESERVATION_NOT_IN_CASE');
    expect(((await world.service.get(c.id)) as Case).actions).toEqual([]);
  });
});
