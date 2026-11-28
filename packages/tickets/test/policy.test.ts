import { describe, expect, it } from 'vitest';
import { executionProof } from './execution-proof.js';
import {
  bot,
  lastPolicy,
  lena,
  makeWorld,
  must,
  nadia,
  openAnna,
  pmLeadBerlin,
  policyEvents,
  priya,
  run,
  seniorManager,
  sophie,
} from './fixtures.js';

describe('action tiers', () => {
  it('bot may propose safe_auto but a report is not execution proof', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'share_self_help_tip',
      params: { tip: 'electric_heater' },
      reason: 'Heater in cupboard',
    });
    const action = proposed.case.actions[0];
    expect(action?.tier).toBe('safe_auto');
    expect(proposed.case.status).toBe('open');
    const executed = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(bot),
      caseId: c.id,
      actor: bot,
      actionId: action?.id ?? '',
    });
    expect(executed.case.actions[0]?.state).toBe('proposed');
    expect(lastPolicy(executed.events)).toMatchObject({
      allowed: false,
      rule: 'receipt_not_completed',
    });
  });

  it('bot may only propose one_tap: it waits for the right approver', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 160,
      params: {},
      reason: 'Monday 08:00',
    });
    const action = proposed.case.actions[0];
    expect(action?.tier).toBe('one_tap');
    expect(action?.requiredApprover).toEqual({ kind: 'team', team: 'property_management_de' });
    expect(proposed.case.status).toBe('awaiting_approval');
    expect(proposed.case.waitingOn).toBe('approval');
    const tryExecute = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(bot),
      caseId: c.id,
      actor: bot,
      actionId: action?.id ?? '',
    });
    expect(lastPolicy(tryExecute.events)).toMatchObject({ allowed: false, rule: 'needs_approval' });
    const tryApprove = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: bot,
      actionId: action?.id ?? '',
    });
    expect(lastPolicy(tryApprove.events)).toMatchObject({
      allowed: false,
      rule: 'only_staff_approve',
    });
  });

  it('bot can never propose human_only, and the denial is an event', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const result = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'refund',
      amountEur: 100,
      params: {},
      reason: 'guest asked',
    });
    expect(result.case.actions).toHaveLength(0);
    expect(lastPolicy(result.events)).toMatchObject({
      allowed: false,
      rule: 'bot_cannot_propose_human_only',
      actionType: 'refund',
    });
    expect((await world.service.history(c.id)).some((e) => e.type === 'PolicyEvaluated')).toBe(
      true,
    );
  });
});

describe('approval authority and limits (placeholders: GC 100, GX 500 EUR)', () => {
  it('staff approve only within their team authority', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'offer_compensation',
      amountEur: 150,
      params: {},
      reason: 'cold night',
    });
    const id = p.case.actions[0]?.id ?? '';
    expect(p.case.actions[0]?.requiredApprover).toEqual({ kind: 'team', team: 'guest_experience' });
    const denied = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: lena,
      actionId: id,
    });
    expect(lastPolicy(denied.events)).toMatchObject({
      allowed: false,
      rule: 'outside_team_authority',
    });
    expect(lastPolicy(denied.events)?.reason).toContain('up to 100 EUR');
    const approved = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: priya,
      actionId: id,
    });
    expect(approved.case.actions[0]?.state).toBe('approved');
  });

  it('raising the amount above the team limit escalates to the next approver', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'offer_compensation',
      amountEur: 80,
      params: {},
      reason: 'cold night',
    });
    const id = p.case.actions[0]?.id ?? '';
    expect(p.case.actions[0]?.requiredApprover).toEqual({ kind: 'team', team: 'guest_comm_de_at' });
    const r = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: lena,
      actionId: id,
      amountEur: 140,
    });
    expect(r.events.map((e) => e.type)).toEqual(['ApprovalRerouted', 'PolicyEvaluated']);
    expect(r.case.actions[0]?.requiredApprover).toEqual({ kind: 'team', team: 'guest_experience' });
    expect(r.case.actions[0]?.state).toBe('proposed');
  });

  it('very large amounts need FinOps AND a senior, two different people', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: lena,
      actionType: 'offer_compensation',
      amountEur: 900,
      params: {},
      reason: 'full stay',
    });
    const id = p.case.actions[0]?.id ?? '';
    expect(p.case.actions[0]?.requiredApprover).toEqual({ kind: 'finops_and_senior' });
    const first = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: nadia,
      actionId: id,
    });
    expect(first.case.actions[0]?.state).toBe('proposed');
    const second = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: seniorManager,
      actionId: id,
    });
    expect(second.case.actions[0]?.state).toBe('approved');
  });
});

describe('owner consent', () => {
  const overBudget = async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 340,
      params: { visitAt: '2026-11-28T15:00:00.000Z' },
      reason: 'today 16:00 with surcharge',
    });
    const actionId = p.case.actions[0]?.id ?? '';
    return { world, c, actionId, action: p.case.actions[0] };
  };

  it('over the 300 EUR Lindenhof budget: consent required, execution blocked until recorded', async () => {
    const { world, c, actionId, action } = await overBudget();
    expect(action?.needsOwnerConsent).toBe(true);
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: sophie, actionId });
    const blocked = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(sophie),
      caseId: c.id,
      actor: sophie,
      actionId,
    });
    expect(lastPolicy(blocked.events)).toMatchObject({
      allowed: false,
      rule: 'owner_consent_missing',
    });
    expect(blocked.case.waitingOn).toBe('owner_consent');
  });

  it('only Property Management may request consent', async () => {
    const { world, c, actionId } = await overBudget();
    const byGc = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: lena,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    expect(lastPolicy(byGc.events)).toMatchObject({
      allowed: false,
      rule: 'only_property_management_contacts_owners',
    });
    const byBot = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: bot,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    expect(lastPolicy(byBot.events)?.allowed).toBe(false);
    const byPm = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    expect(byPm.case.ownerConsents[0]?.status).toBe('pending');
  });

  it('a phone call is a note; only written consent unlocks spending', async () => {
    const { world, c, actionId } = await overBudget();
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: sophie, actionId });
    const req = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    const consentId = req.case.ownerConsents[0]?.id ?? '';
    const phone = await run(world, {
      type: 'RecordOwnerReply',
      caseId: c.id,
      actor: sophie,
      consentId,
      reply: 'granted',
      channel: 'phone',
    });
    expect(phone.case.ownerConsents[0]?.status).toBe('pending');
    expect(phone.case.internalNotes.at(-1)?.text).toContain('Not written consent');
    expect(lastPolicy(phone.events)).toMatchObject({
      allowed: false,
      rule: 'verbal_consent_does_not_unlock',
    });
    const email = await run(world, {
      type: 'RecordOwnerReply',
      caseId: c.id,
      actor: sophie,
      consentId,
      reply: 'granted',
      channel: 'email',
    });
    expect(email.case.ownerConsents[0]?.status).toBe('granted');
    const executed = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(sophie),
      caseId: c.id,
      actor: sophie,
      actionId,
    });
    expect(executed.case.actions[0]?.state).toBe('executed');
  });

  it('PM lead may decide without the owner only after 60 min, urgent heating/water, never for changes to the flat', async () => {
    const { world, c, actionId } = await overBudget();
    const req = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    const consentId = req.case.ownerConsents[0]?.id ?? '';
    const tooEarly = await run(world, {
      type: 'OverrideOwnerConsent',
      caseId: c.id,
      actor: pmLeadBerlin,
      consentId,
      reason: 'cold child',
    });
    expect(lastPolicy(tooEarly.events)).toMatchObject({ allowed: false, rule: 'wait_for_owner' });
    world.clock.advanceMinutes(61);
    const notLead = await run(world, {
      type: 'OverrideOwnerConsent',
      caseId: c.id,
      actor: sophie,
      consentId,
      reason: 'cold child',
    });
    expect(lastPolicy(notLead.events)).toMatchObject({
      allowed: false,
      rule: 'only_pm_lead_overrides',
    });
    const ok = await run(world, {
      type: 'OverrideOwnerConsent',
      caseId: c.id,
      actor: pmLeadBerlin,
      consentId,
      reason: 'cold child',
    });
    expect(ok.case.ownerConsents[0]?.status).toBe('overridden');

    // a new boiler is a change to the flat: never overridable
    const boiler = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: sophie,
      actionType: 'change_to_flat',
      amountEur: 4380,
      params: { what: 'new boiler' },
      reason: 'offer Kowalczyk',
    });
    const boilerId = boiler.case.actions.at(-1)?.id ?? '';
    const req2 = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId: boilerId,
      purpose: 'new boiler',
      channel: 'email',
    });
    const consent2 = req2.case.ownerConsents.at(-1)?.id ?? '';
    world.clock.advanceMinutes(61);
    const denied = await run(world, {
      type: 'OverrideOwnerConsent',
      caseId: c.id,
      actor: pmLeadBerlin,
      consentId: consent2,
      reason: 'x',
    });
    expect(lastPolicy(denied.events)).toMatchObject({
      allowed: false,
      rule: 'changes_to_the_flat_need_written_consent',
    });
  });

  it('safety and access fixes are never blocked waiting for consent', async () => {
    const world = await makeWorld();
    const c = must(
      await world.service.openFromGuestCase(
        {
          schemaVersion: 1,
          extractionId: 'smoke-1',
          conversationId: 'be5d2c5a-1e5b-41fc-acc8-6c0e6b1fb948',
          reservationId: 'rsv-20f03ee86992',
          reportedAt: '2026-11-28T03:12:00+01:00',
          language: 'de',
          category: 'safety',
          title: 'Smoke detector beeps in kids room',
          summary: 'Beeps every few seconds',
          suggestedPriority: 'medium',
          confidence: 0.9,
        },
        bot,
      ),
    ).case;
    expect(c.priority).toBe('urgent');
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'replace_equipment',
      amountEur: 450,
      params: { item: 'smoke detector' },
      reason: 'end of life',
    });
    expect(p.case.actions[0]?.needsOwnerConsent).toBe(false);
    expect(p.case.actions[0]?.policyNotes.join(' ')).toContain('never blocked');
  });
});

describe('audit', () => {
  it('every policy decision, allowed or denied, is recorded', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'refund',
      amountEur: 10,
      params: {},
      reason: 'x',
    });
    await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'send_guest_message',
      params: {},
      reason: 'update',
    });
    const decisions = policyEvents(await world.service.history(c.id)).map((e) => e.payload.allowed);
    expect(decisions).toEqual([false, true]);
  });
});
