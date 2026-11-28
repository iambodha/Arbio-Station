import { describe, expect, it } from 'vitest';
import { defaultConfig, type StaffMember } from '../src/config/index.js';
import { dutyIntervals, isOnDuty, shiftEndToPrompt } from '../src/core/shift.js';
import type { Case } from '../src/domain/case.js';
import type { CaseEvent } from '../src/domain/events.js';
import { CaseService } from '../src/service/case-service.js';
import { gcLead } from './actors.js';
import { lena, makeWorld, marek, openAnna, run, sophie, type TestWorld } from './fixtures.js';
import { at } from './helpers.js';

const ofType = <T extends CaseEvent['type']>(events: readonly CaseEvent[], type: T) =>
  events.filter((e): e is Extract<CaseEvent, { type: T }> => e.type === type);

const member = (staffId: string): StaffMember => {
  const m = defaultConfig.staff.find((s) => s.staffId === staffId);
  if (!m) throw new Error(staffId);
  return m;
};

const handOverToPm = async (world: TestWorld, c: Case) =>
  run(world, {
    type: 'HandOverTicket',
    caseId: c.id,
    actor: lena,
    ticketId: c.id,
    toTeam: 'property_management_de',
    reason: 'Boiler',
  });

describe('tick: a handover not accepted within config.handover.acceptWithinMinutes is escalated once', () => {
  it('escalates after 15 min to the lead of the receiving team, exactly once', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await handOverToPm(world, c);
    world.clock.advanceMinutes(14);
    expect(ofType(await world.service.tickAll(), 'HandoverEscalated')).toEqual([]);
    world.clock.advanceMinutes(1);
    const escalated = ofType(await world.service.tickAll(), 'HandoverEscalated');
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.payload).toMatchObject({
      ticketId: c.id,
      handoverId: 'hnd-000000000001',
      waitedMinutes: 15,
      escalatedTo: {
        kind: 'person',
        id: 'jonas.albrecht',
        team: 'property_management_de',
        ticketId: c.id,
      },
    });
    const state = (await world.service.get(c.id)) as Case;
    expect(state.pendingHandover?.escalatedAt).toBe('2026-11-28T09:15:00.000Z');
    // The escalation target is a proper field on the pending handover (NEEDS-lane-A §2).
    expect(state.pendingHandover?.escalatedTo).toMatchObject({
      kind: 'person',
      id: 'jonas.albrecht',
    });
    world.clock.advanceMinutes(30);
    expect(ofType(await world.service.tickAll(), 'HandoverEscalated')).toEqual([]);
  });

  it('a team without a lead in config.staff escalates to the team; an on-duty lead comes first', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: { kind: 'other', owningTeam: 'property_management_de', description: 'x' },
    });
    const taskId = added.case.subtickets[0]?.id ?? '';
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      reason: 'Call the guest',
    });
    world.clock.advanceMinutes(15);
    const [toTeam] = ofType(await world.service.tickAll(), 'HandoverEscalated');
    expect(toTeam?.payload.escalatedTo).toMatchObject({
      kind: 'team',
      id: 'guest_comm_de_at',
      ticketId: taskId,
    });
    // Two leads: the one on duty now (on call this weekend) wins over the one off duty.
    const config = {
      ...defaultConfig,
      staff: [{ ...member('stefan.huber'), roles: ['lead' as const] }, ...defaultConfig.staff],
    };
    const service = new CaseService({
      store: world.store,
      data: world.service.data,
      jobPlan: world.plan,
      clock: world.clock,
      ids: world.ids,
      config,
    });
    await service.execute({
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: { kind: 'other', owningTeam: 'guest_comm_de_at', description: 'Vienna' },
    });
    const state = (await service.get(c.id)) as Case;
    await service.execute({
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: state.subtickets.at(-1)?.id ?? '',
    });
    await service.execute({
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: state.subtickets.at(-1)?.id ?? '',
      toTeam: 'property_management_at',
      reason: 'Vienna flat',
    });
    world.clock.advanceMinutes(15);
    const [vienna] = ofType(await service.tickAll(), 'HandoverEscalated');
    expect(isOnDuty(member('stefan.huber'), world.clock.now())).toBe(false);
    expect(isOnDuty(member('katharina.gruber'), world.clock.now())).toBe(true);
    expect(vienna?.payload.escalatedTo).toMatchObject({ kind: 'person', id: 'katharina.gruber' });
  });

  it('an accepted or declined handover is not escalated', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await handOverToPm(world, c);
    await run(world, { type: 'AcceptHandover', caseId: c.id, actor: sophie, ticketId: c.id });
    world.clock.advanceMinutes(30);
    expect(ofType(await world.service.tickAll(), 'HandoverEscalated')).toEqual([]);
  });
});

describe('tick: shift end prompts (config.staff from people.json, config.shift.promptMinutesBefore)', () => {
  it('Lena (Sat 07–15) holding a ticket is prompted once at 14:30, for each ticket she holds', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: { kind: 'contact_guest', owningTeam: 'guest_comm_de_at', description: 'Call' },
    });
    const taskId = added.case.subtickets[0]?.id ?? '';
    await run(world, { type: 'StartSubticket', caseId: c.id, actor: lena, subticketId: taskId });
    world.clock.set(at('2026-11-28T14:29:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
    world.clock.set(at('2026-11-28T14:30:00'));
    const prompts = ofType(await world.service.tickAll(), 'ShiftEndPrompted');
    expect(prompts.map((e) => e.payload)).toEqual([
      { ticketId: c.id, assignee: 'lena.hartmann', offDutyAt: '2026-11-28T14:00:00.000Z' },
      { ticketId: taskId, assignee: 'lena.hartmann', offDutyAt: '2026-11-28T14:00:00.000Z' },
    ]);
    world.clock.set(at('2026-11-28T14:50:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
    const state = (await world.service.get(c.id)) as Case;
    expect(state.subtickets[0]?.nextActor).toMatchObject({ kind: 'person', id: 'lena.hartmann' });
    expect(state.subtickets[0]?.nextActor.reason).toContain('hand this over');
  });

  it('no prompt while a handover is pending; a late tick (≤ 30 min after the end) still prompts', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    await handOverToPm(world, c);
    world.clock.set(at('2026-11-28T14:40:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
    const late = await makeWorld();
    const d = await openAnna(late);
    await run(late, { type: 'ClaimTicket', caseId: d.id, actor: lena, ticketId: d.id });
    late.clock.set(at('2026-11-28T15:20:00'));
    expect(ofType(await late.service.tickAll(), 'ShiftEndPrompted')[0]?.payload.offDutyAt).toBe(
      '2026-11-28T14:00:00.000Z',
    );
  });

  it('touching windows are one shift: Marek (night phone 23:00–07:00) is not prompted at midnight', async () => {
    const world = await makeWorld(at('2026-11-28T23:00:00'));
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: marek, ticketId: c.id });
    world.clock.set(at('2026-11-28T23:45:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
    world.clock.set(new Date('2026-11-29T06:30:00+01:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')[0]?.payload).toMatchObject({
      assignee: 'marek.nowak',
      offDutyAt: '2026-11-29T06:00:00.000Z',
    });
  });

  it('a prompt ends when the ticket changes hands (release, claim, accepted handover)', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    world.clock.set(at('2026-11-28T14:30:00'));
    await world.service.tickAll();
    const released = await run(world, {
      type: 'ReleaseTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      reason: 'Shift ends',
    });
    expect(released.case.shiftEndPrompt).toBeNull();
    // The prompt stays in the escalation history; only the open prompt is cleared.
    expect(released.case.escalations.some((x) => x.step.startsWith('shift_end:'))).toBe(true);
    // Lena takes it back later the same day: no stale "hand over" for the old shift end.
    const back = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
    });
    expect(back.case.nextActor.reason).not.toContain('hand this over');
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
  });

  it('people not in config.staff (demo accounts) are never prompted', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: gcLead, ticketId: c.id });
    world.clock.set(at('2026-11-28T22:45:00'));
    expect(ofType(await world.service.tickAll(), 'ShiftEndPrompted')).toEqual([]);
  });

  it('duty intervals merge regular and on-call windows (Sophie on call all weekend = one shift)', () => {
    const sophieShift = dutyIntervals(member('sophie.wendt'), at('2026-11-28T10:00:00'));
    expect(sophieShift.map((i) => [i.start.toISOString(), i.end.toISOString()])).toEqual([
      ['2026-11-27T23:00:00.000Z', '2026-11-29T23:00:00.000Z'],
    ]);
    expect(shiftEndToPrompt(member('sophie.wendt'), at('2026-11-28T23:50:00'), 30)).toBeNull();
    expect(
      shiftEndToPrompt(member('tomas.ribeiro'), at('2026-11-28T22:31:00'), 30)?.toISOString(),
    ).toBe('2026-11-28T22:00:00.000Z');
  });
});
