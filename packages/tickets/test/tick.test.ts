import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import { computeDueAt } from '../src/core/sla.js';
import { tick } from '../src/core/tick.js';
import type { Case } from '../src/domain/case.js';
import type { CaseEvent } from '../src/domain/events.js';
import { assessBuildingScope, proposeBuildingIncident } from '../src/incidents/candidates.js';
import { SequentialIdGenerator } from '../src/shared/ids.js';
import { bot, guestCase, lena, makeWorld, must, openAnna, run, sophie } from './fixtures.js';
import { at } from './helpers.js';

const types = (events: readonly CaseEvent[]) => events.map((e) => e.type);

describe('SLA due times (HOW_WE_WORK "How fast")', () => {
  it('urgent 5 min, high 2 h, low 24 h, medium = end of the team working day', () => {
    const t = at('2026-11-28T10:00:00');
    expect(computeDueAt('urgent', t, 'guest_comm_de_at', defaultConfig).toISOString()).toBe(
      '2026-11-28T09:05:00.000Z',
    );
    expect(computeDueAt('high', t, 'guest_comm_de_at', defaultConfig).toISOString()).toBe(
      '2026-11-28T11:00:00.000Z',
    );
    expect(computeDueAt('low', t, 'guest_comm_de_at', defaultConfig).toISOString()).toBe(
      '2026-11-29T09:00:00.000Z',
    );
    expect(computeDueAt('medium', t, 'guest_comm_de_at', defaultConfig).toISOString()).toBe(
      '2026-11-28T22:00:00.000Z',
    );
  });

  it('a medium case reported outside the team hours is due at the end of its next working day', () => {
    expect(
      computeDueAt(
        'medium',
        at('2026-11-28T23:30:00'),
        'guest_comm_de_at',
        defaultConfig,
      ).toISOString(),
    ).toBe('2026-11-29T22:00:00.000Z'); // Sunday 23:00
    expect(
      computeDueAt(
        'medium',
        at('2026-11-28T10:00:00'),
        'property_management_de',
        defaultConfig,
      ).toISOString(),
    ).toBe('2026-11-30T17:00:00.000Z'); // Monday 18:00
  });
});

describe('tick: SLA timers', () => {
  it('fires due soon, then breached, each exactly once', async () => {
    const world = await makeWorld(at('2026-11-28T10:00:00'));
    const c = must(
      await world.service.openFromGuestCase(
        guestCase({
          category: 'item_request',
          suggestedPriority: 'medium',
          vulnerableGuests: false,
          reportedAt: '2026-11-28T10:00:00+01:00',
        }),
        bot,
      ),
    ).case;
    expect(c.dueAt).toBe('2026-11-28T22:00:00.000Z');
    world.clock.set(at('2026-11-28T22:05:00'));
    expect(types(await world.service.tickAll())).toEqual(['SlaDueSoon']);
    expect(await world.service.tickAll()).toEqual([]);
    world.clock.set(at('2026-11-28T23:00:00'));
    expect(types(await world.service.tickAll())).toEqual(['SlaBreached']);
    expect(await world.service.tickAll()).toEqual([]);
  });

  it('stops once the first response happened', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'ChangeStatus',
      caseId: c.id,
      actor: lena,
      to: 'in_progress',
      reason: 'on it',
    });
    await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: lena,
      reservationId: 'rsv-3eeb36b503f1',
      kind: 'first_response',
      channel: 'chat',
    });
    world.clock.advanceMinutes(60);
    const events = await world.service.tickAll();
    expect(events.filter((e) => e.type === 'SlaBreached' && e.payload.target === 'ticket')).toEqual(
      [],
    );
  });
});

describe('tick: building emergency (HOW_WE_WORK §11)', () => {
  const incidentWithoutPlan = async () => {
    const world = await makeWorld();
    const sarah = must(
      await world.service.openFromGuestCase(
        guestCase({
          reservationId: 'rsv-03585cf0370c',
          conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
          vulnerableGuests: false,
        }),
        bot,
      ),
    ).case;
    const { incident } = must(await world.service.escalateToBuildingIncident(sarah.id, lena));
    return { world, incident, sarah };
  };

  it('first message within 5 min, call again after 15 min, PM lead decides after 60 min', async () => {
    const { world, incident, sarah } = await incidentWithoutPlan();
    expect(incident.isBuildingEmergency).toBe(true);
    world.clock.advanceMinutes(5);
    const at5 = await world.service.tickAll();
    // Guest updates live on the guest's own (live child) case; escalations on the incident.
    expect(types(at5.filter((e) => e.caseId === sarah.id))).toContain('GuestUpdateDue');
    expect(types(at5.filter((e) => e.caseId === incident.id))).toEqual([]);
    world.clock.advanceMinutes(10);
    const at15 = (await world.service.tickAll()).filter((e) => e.caseId === incident.id);
    expect(types(at15)).toEqual(['EscalationStepReached', 'SubticketOpened']);
    world.clock.advanceMinutes(45);
    const at60 = await world.service.tickAll();
    expect(types(at60)).toContain('EscalationStepReached');
    const state = (await world.service.get(incident.id)) as Case;
    const leadTask = state.subtickets.find((t) => t.kind === 'pm_lead_decision');
    expect(leadTask?.owningTeam).toBe('property_management_de');
    expect(leadTask?.needsLead).toBe(true);
    expect(
      state.subtickets.find((t) => t.kind === 'call_building_management_again')?.owningTeam,
    ).toBe('guest_comm_de_at');
    // only a lead may complete the lead's decision task
    const denied = await run(world, {
      type: 'CompleteSubticket',
      caseId: incident.id,
      actor: sophie,
      subticketId: leadTask?.id ?? '',
    });
    expect(denied.events[0]?.type).toBe('PolicyEvaluated');
  });

  it('a plan stops the escalation; when its ETA passes without a fix the clock restarts', async () => {
    const { world, incident } = await incidentWithoutPlan();
    await run(world, {
      type: 'RecordExternalReport',
      caseId: incident.id,
      actor: lena,
      party: { kind: 'building_management', name: 'HV Brandl' },
      outcome: { kind: 'plan', eta: at('2026-11-28T11:00:00').toISOString(), etaPrecision: 'time' },
      text: 'Fixed by 11:00',
    });
    world.clock.set(at('2026-11-28T10:50:00'));
    expect(
      types(await world.service.tickAll()).filter((t) => t === 'EscalationStepReached'),
    ).toEqual([]);
    world.clock.set(at('2026-11-28T11:16:00'));
    const events = await world.service.tickAll();
    const escalation = events.find((e) => e.type === 'EscalationStepReached');
    expect(escalation?.type === 'EscalationStepReached' && escalation.payload.step).toBe(
      'call_again',
    );
  });
});

describe('tick: owner consent and routing', () => {
  it('60 min without written consent on an urgent heating case → PM lead decision task', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 340,
      params: {},
      reason: 'today',
    });
    await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId: p.case.actions[0]?.id ?? '',
      purpose: 'repair 340 EUR',
      channel: 'email',
    });
    world.clock.advanceMinutes(59);
    expect(
      (await world.service.tickAll()).filter((e) => e.type === 'EscalationStepReached'),
    ).toEqual([]);
    world.clock.advanceMinutes(1);
    const events = await world.service.tickAll();
    const escalation = events.find((e) => e.type === 'EscalationStepReached');
    expect(escalation?.type === 'EscalationStepReached' && escalation.payload.step).toBe(
      'pm_lead_decides',
    );
    const state = (await world.service.get(c.id)) as Case;
    expect(state.subtickets.at(-1)).toMatchObject({
      kind: 'pm_lead_decision',
      needsLead: true,
      owningTeam: 'property_management_de',
    });
  });

  it('Guest Experience off on Saturday: the approval waits, Guest Communication may decide within its limit', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'offer_compensation',
      amountEur: 121,
      params: {},
      reason: 'cold night',
    });
    const events = await world.service.tickAll();
    const unavailable = events.find((e) => e.type === 'ApproverUnavailable');
    expect(unavailable?.type === 'ApproverUnavailable' && unavailable.payload).toMatchObject({
      approver: { kind: 'team', team: 'guest_experience' },
      availableFrom: '2026-11-30T08:00:00.000Z',
      fallbackTeam: 'guest_comm_de_at',
      fallbackLimitEur: 100,
    });
    const state = (await world.service.get(c.id)) as Case;
    expect(state.subtickets.at(-1)).toMatchObject({
      kind: 'decide_compensation',
      owningTeam: 'guest_comm_de_at',
    });
  });

  it('a Guest Experience task that cannot wait until Monday is handed to Guest Communication', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'decide_compensation',
        owningTeam: 'guest_experience',
        description: 'Missing essential item',
        priority: 'high',
      },
    });
    const events = await world.service.tickAll();
    expect(types(events)).not.toContain('TaskHandedOver');
    const handover = events.find((e) => e.type === 'HandoverRequested');
    expect(handover?.type === 'HandoverRequested' && handover.payload.handover).toMatchObject({
      fromTeam: 'guest_experience',
      toTeam: 'guest_comm_de_at',
    });
    // Pending until Guest Communication accepts it.
    const pending = (await world.service.get(c.id)) as Case;
    const task = pending.subtickets[0];
    expect(task?.owningTeam).toBe('guest_experience');
    const accepted = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: lena,
      ticketId: task?.id ?? '',
    });
    expect(accepted.case.subtickets[0]?.owningTeam).toBe('guest_comm_de_at');
  });

  it('tick is a pure function of (now, state): calling it twice at the same instant adds nothing', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const sarah = must(
      await world.service.openFromGuestCase(
        guestCase({
          reservationId: 'rsv-03585cf0370c',
          conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
        }),
        bot,
      ),
    ).case;
    const assessment = assessBuildingScope(sarah, data, defaultConfig);
    expect(assessment).not.toBeNull();
    const proposal = proposeBuildingIncident(
      assessment as NonNullable<typeof assessment>,
      [sarah],
      data,
      world.clock.now(),
      defaultConfig,
    );
    const incident = must(await world.service.openProactive(proposal)).case;
    const later = new Date(world.clock.now().getTime() + 20 * 60_000);
    const a = tick(later, incident, data, { ids: new SequentialIdGenerator() });
    const b = tick(later, incident, data, { ids: new SequentialIdGenerator() });
    expect(a).toEqual(b);
  });
});
