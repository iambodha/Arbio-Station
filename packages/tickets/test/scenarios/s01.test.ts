import { beforeAll, describe, expect, it } from 'vitest';
import type { Case } from '../../src/domain/case.js';
import { closeBlockers } from '../../src/domain/status.js';
import { replaySituations } from '../../src/simulation/harness.js';
import { lastPolicy, makeWorld, mustFail, pmLeadBerlin, type TestWorld } from '../fixtures.js';
import {
  checkpointsS01,
  ENABLED_S01,
  handlersS01,
  type S01State,
  setupS01,
} from './s01.mapping.js';

describe('Scenario S01: unit case with approvals, owner consent and an honest wait', () => {
  let world: TestWorld;
  let s: S01State;
  let final: Case;

  beforeAll(async () => {
    world = await makeWorld();
    s = await setupS01(world);
    const report = await replaySituations({
      data: world.service.data,
      situationIds: ['S01'],
      clock: world.clock,
      handlers: handlersS01(world, s),
      checkpoints: checkpointsS01(world, s),
      enable: ENABLED_S01,
      tick: () => world.service.tickAll(),
    });
    expect(report.unmapped).toEqual([]);
    final = (await world.service.get(s.caseId)) as Case;
  });

  it('technician options become one_tap actions for Property Management; above 300 EUR needs owner consent', () => {
    const c = s.snapshots['11:40'] as Case;
    const today = c.actions.find((a) => a.id === s.todayActionId);
    const monday = c.actions.find((a) => a.id === s.mondayActionId);
    expect(today).toMatchObject({
      tier: 'one_tap',
      requiredApprover: { kind: 'team', team: 'property_management_de' },
      needsOwnerConsent: true,
    });
    expect(monday).toMatchObject({ tier: 'one_tap', needsOwnerConsent: false });
    expect(c.status).toBe('awaiting_approval');
    expect(c.ownerConsents[0]?.status).toBe('pending');
    expect(c.guestOwnerTeam).toBe('guest_comm_de_at');
  });

  it('the owner is out of office: consent stays pending', () => {
    const c = s.snapshots['12:10'] as Case;
    expect(c.ownerConsents[0]).toMatchObject({
      status: 'pending',
      ownerUnavailableUntil: '2026-11-30T08:00:00.000Z',
    });
  });

  it('after the 60-minute rule the Property Management lead decides', async () => {
    const before = s.snapshots['12:45 before lead'] as Case;
    expect(before.escalations).toContainEqual(
      expect.objectContaining({ step: 'pm_lead_decides', ref: s.consentId }),
    );
    expect(before.subtickets.find((t) => t.kind === 'pm_lead_decision')).toMatchObject({
      owningTeam: 'property_management_de',
      needsLead: true,
    });
    const after = s.snapshots['12:45'] as Case;
    expect(after.ownerConsents[0]?.status).toBe('overridden');
    expect(after.actions.find((a) => a.id === s.todayActionId)?.state).toBe('executed');
    expect(after.actions.find((a) => a.id === s.mondayActionId)?.state).toBe('rejected');
    expect(after.status).toBe('waiting_on_external');
    expect(after.waitingReason).toBe('technician_visit');
    const history = await world.service.history(s.caseId);
    const override = history.find(
      (e) => e.type === 'PolicyEvaluated' && e.payload.subject === 'override_owner_consent',
    );
    expect(override?.type === 'PolicyEvaluated' && override.payload).toMatchObject({
      allowed: true,
      rule: 'pm_lead_decides_after_60_min',
    });
  });

  it('"book us a hotel": no free Arbio unit tonight, so the bot proposes a hotel; it waits for the PM lead (Saturday)', () => {
    expect(s.tonightOption?.actionType).toBe('book_hotel');
    const c = s.snapshots['13:30'] as Case;
    const hotel = c.actions.find((a) => a.id === s.hotelActionId);
    expect(hotel).toMatchObject({
      type: 'book_hotel',
      tier: 'one_tap',
      state: 'proposed',
      requiredApprover: { kind: 'team_lead', team: 'property_management_de' },
    });
    expect(hotel?.proposedBy).toEqual({ source: 'bot', actorId: 'bipo' });
    expect(c.status).toBe('awaiting_approval');
    expect(c.waitingOn).toBe('approval');
  });

  it('"part arrives Monday": waits on an external party and cannot close', async () => {
    const c = s.snapshots['16:45'] as Case;
    expect(c.waitingReason).toBe('spare_part');
    expect(c.expectedResolutionAt).toBe('2026-11-30T07:00:00.000Z');
    expect(closeBlockers(final)).toEqual(
      expect.arrayContaining(['fix_not_confirmed', 'open_subtickets', 'pending_actions']),
    );
    const error = mustFail(
      await world.service.execute({
        type: 'ChangeStatus',
        caseId: s.caseId,
        actor: pmLeadBerlin,
        to: 'closed',
        reason: 'done?',
      }),
    );
    expect(['INVALID_TRANSITION', 'CLOSE_GUARD_FAILED']).toContain(error.code);
  });

  it('the guest view says so honestly, without costs, names or owner info', () => {
    const view = s.views['16:45'];
    expect(view?.headline).toBe(
      'The technician needs a spare part to repair the heating and hot water.',
    );
    expect(view?.nextStep).toBe(
      'The part is expected on Monday 30 November. Until then there is no safe quick fix.',
    );
    expect(view?.tips).toContain(
      'There is an electric heater in the hallway cupboard you can use in the meantime.',
    );
    const text = JSON.stringify(view);
    for (const s of [
      'Kowalczyk',
      'EUR',
      '340',
      '4380',
      'Weiß',
      'Lindenhof Grundbesitz',
      'owner',
      'Sophie',
      'lead',
    ]) {
      expect(text).not.toContain(s);
    }
  });

  it('a new boiler is a change to the flat: "let us talk by phone first" is not consent, and the lead cannot override it', async () => {
    const c = s.snapshots['Mon 09:15'] as Case;
    expect(c.ownerConsents.find((x) => x.id === s.boilerConsentId)?.status).toBe('pending');
    expect(c.actions.find((a) => a.id === s.boilerActionId)).toMatchObject({
      tier: 'human_only',
      needsOwnerConsent: true,
      state: 'proposed',
    });
    const r = await world.service.execute({
      type: 'OverrideOwnerConsent',
      caseId: s.caseId,
      actor: pmLeadBerlin,
      consentId: s.boilerConsentId,
      reason: 'try',
    });
    expect(r.ok && lastPolicy(r.value.events)).toMatchObject({
      allowed: false,
      rule: 'changes_to_the_flat_need_written_consent',
    });
  });
});
