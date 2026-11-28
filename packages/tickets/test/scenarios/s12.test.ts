/**
 * S12 · An old promise. Owen (rsv-4008fed7aa7f, Loft 31, 10–14 Nov) was promised a gesture
 * for a night without heating; nobody followed up. He asks for 40% back and threatens a review.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { suggestCompensation } from '../../src/compensation/suggest.js';
import type { Case } from '../../src/domain/case.js';
import type { GuestCaseInputDraft } from '../../src/domain/guest-case.js';
import { replaySituations } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, lastPolicy, lena, makeWorld, must, type TestWorld } from '../fixtures.js';

const OWEN = 'rsv-4008fed7aa7f';
const owen = (
  extractionId: string,
  patch: Partial<GuestCaseInputDraft> = {},
): GuestCaseInputDraft => ({
  schemaVersion: 1,
  extractionId,
  conversationId: 'fea2743b-3344-4fac-a236-d5e7261a718a',
  reservationId: OWEN,
  reportedAt: '2026-11-28T08:12:00+01:00',
  language: 'en',
  category: 'compensation',
  title: 'Promised compensation for a night without heating never came',
  summary:
    'Told on 12 Nov that Guest Experience would contact him. Nobody did. Asks 40% back; mentions the review.',
  suggestedPriority: 'high',
  reviewThreat: true,
  demandedCompensation: { percentOfStay: 40 },
  impact: { nightsAffected: 1, severity: 'severe' },
  confidence: 0.9,
  ...patch,
});

describe('Scenario S12: review threat and compensation approval levels', () => {
  let world: TestWorld;
  let caseId: string;
  let botActionId: string;
  let botGrant: ReturnType<typeof lastPolicy>;
  let gcGrant: ReturnType<typeof lastPolicy>;
  let afterTick: Case;
  let final: Case;

  beforeAll(async () => {
    world = await makeWorld();
    const c = must(await world.service.openFromGuestCase(owen('S12-0812'), bot)).case;
    caseId = c.id;
    const reservation = world.service.data.reservation(OWEN);
    const suggestion = suggestCompensation(
      c.facts,
      reservation as NonNullable<typeof reservation>,
      world.service.config,
    );
    const proposed = must(
      await world.service.execute({
        type: 'ProposeAction',
        caseId,
        actor: bot,
        actionType: 'offer_compensation',
        amountEur: suggestion?.amountEur ?? 0,
        params: { basis: suggestion?.basis ?? '' },
        reason: 'Night without heating, promise not kept',
      }),
    ).case;
    botActionId = proposed.actions.at(-1)?.id ?? '';
    botGrant = lastPolicy(
      must(
        await world.service.execute({
          type: 'ApproveAction',
          caseId,
          actor: bot,
          actionId: botActionId,
        }),
      ).events,
    );
    gcGrant = lastPolicy(
      must(
        await world.service.execute({
          type: 'ApproveAction',
          caseId,
          actor: lena,
          actionId: botActionId,
        }),
      ).events,
    );
    await world.service.tickAll();
    afterTick = (await world.service.get(caseId)) as Case;

    await replaySituations({
      data: world.service.data,
      situationIds: ['S12'],
      clock: world.clock,
      tick: () => world.service.tickAll(),
      enable: ['S12 2026-11-28T16:00'],
      handlers: {
        'S12 2026-11-28T15:00': async () => {
          must(
            await world.service.execute({
              type: 'UpdateFacts',
              caseId,
              actor: bot,
              guestCase: owen('S12-1500', {
                summary: 'No answer yet; writing the review tonight.',
              }),
            }),
          );
          // Guest Communication offers what it may decide alone; the rest waits for Guest Experience.
          const p = must(
            await world.service.execute({
              type: 'ProposeAction',
              caseId,
              actor: lena,
              actionType: 'offer_compensation',
              amountEur: 100,
              params: {},
              reason: 'Within GC limit, GX off until Monday',
            }),
          ).case;
          const id = p.actions.at(-1)?.id ?? '';
          must(
            await world.service.execute({
              type: 'ApproveAction',
              caseId,
              actor: lena,
              actionId: id,
            }),
          );
          must(
            await world.service.execute({
              type: 'ExecuteAction',
              proof: executionProof(lena),
              caseId,
              actor: lena,
              actionId: id,
            }),
          );
          must(
            await world.service.execute({
              type: 'RecordGuestNotified',
              caseId,
              actor: lena,
              reservationId: OWEN,
              kind: 'offer',
              channel: 'chat',
            }),
          );
        },
        'S12 2026-11-28T16:00': async () => {
          must(
            await world.service.execute({
              type: 'UpdateFacts',
              caseId,
              actor: bot,
              guestCase: owen('S12-1600', {
                summary: 'Offered less than asked: will open a case with Airbnb.',
              }),
            }),
          );
        },
      },
    });
    final = (await world.service.get(caseId)) as Case;
  });

  it('the threat does not change the proposed amount: policy amount, not the 40% demand', () => {
    const reservation = world.service.data.reservation(OWEN);
    const r = reservation as NonNullable<typeof reservation>;
    const withThreat = suggestCompensation(
      { impact: { nightsAffected: 1, severity: 'severe' } },
      r,
      world.service.config,
    );
    const facts = final.facts;
    expect(suggestCompensation(facts, r, world.service.config)).toEqual(withThreat);
    expect(withThreat?.amountEur).toBe(121); // 1 night × 121 EUR × 100%
    const action = final.actions.find((a) => a.id === botActionId);
    expect(action?.amount).toEqual({ amount: 121, currency: 'EUR' });
    expect(action?.amount?.amount).not.toBe(Math.round(0.4 * r.pricing.accommodation));
    expect(final.priority).toBe('high');
  });

  it('the bot cannot grant it; above the Guest Communication limit it needs Guest Experience', () => {
    expect(botGrant).toMatchObject({ allowed: false, rule: 'only_staff_approve' });
    const action = final.actions.find((a) => a.id === botActionId);
    expect(action?.tier).toBe('one_tap');
    expect(action?.requiredApprover).toEqual({ kind: 'team', team: 'guest_experience' });
    expect(gcGrant).toMatchObject({ allowed: false, rule: 'outside_team_authority' });
    expect(gcGrant?.reason).toContain('up to 100 EUR');
  });

  it('Guest Experience is off on Saturday: the core says until when and lets Guest Communication act within its limit', () => {
    const fallback = afterTick.subtickets.find((t) => t.kind === 'decide_compensation');
    expect(fallback?.owningTeam).toBe('guest_comm_de_at');
    expect(fallback?.description).toContain('up to 100 EUR');
  });

  it('a compensation payment alone does not close the case', () => {
    expect(
      final.actions.filter((a) => a.state === 'executed').map((a) => a.amount?.amount),
    ).toEqual([100]);
    expect(final.status).not.toBe('closed');
    expect(final.actions.find((a) => a.id === botActionId)?.state).toBe('proposed');
  });
});
