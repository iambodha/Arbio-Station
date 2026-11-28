import { describe, expect, it } from 'vitest';
import { replay } from '../src/core/evolve.js';
import { deriveNextActor, deriveSubticketNextActor } from '../src/core/tree.js';
import type { Case } from '../src/domain/case.js';
import { NextActorSchema } from '../src/domain/tree.js';
import {
  bot,
  guestCase,
  guestOf,
  lena,
  makeWorld,
  must,
  nadia,
  openAnna,
  pmLeadBerlin,
  run,
  sophie,
  system,
  type TestWorld,
} from './fixtures.js';
import { at } from './helpers.js';

const ANNA = 'rsv-3eeb36b503f1';

const addTask = async (
  world: TestWorld,
  c: Case,
  extra: Record<string, unknown> = {},
): Promise<{ c: Case; taskId: string }> => {
  const added = await run(world, {
    type: 'OpenSubticket',
    caseId: c.id,
    actor: lena,
    subticket: {
      kind: 'organise_technician',
      owningTeam: 'property_management_de',
      description: 'Get a technician',
      ...extra,
    },
  });
  return { c: added.case, taskId: added.case.subtickets.at(-1)?.id ?? '' };
};

/** Anna's case, picked up and answered (first response met). */
const answered = async (world: TestWorld): Promise<Case> => {
  const c = await openAnna(world);
  await run(world, {
    type: 'ChangeStatus',
    caseId: c.id,
    actor: lena,
    to: 'in_progress',
    reason: 'on it',
  });
  return (
    await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: bot,
      reservationId: ANNA,
      kind: 'first_response',
      channel: 'chat',
    })
  ).case;
};

const propose = async (world: TestWorld, c: Case, actionType: string, amountEur?: number) =>
  run(world, {
    type: 'ProposeAction',
    caseId: c.id,
    actor: bot,
    actionType: actionType as 'book_technician',
    ...(amountEur !== undefined ? { amountEur } : {}),
    reason: 'x',
  });

describe('nextActor for a root ticket: precedence, one rule at a time', () => {
  it('1. terminal → the owning team, "Closed" / "Cancelled" / "Merged"', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'GuestReportsFixed',
      caseId: c.id,
      actor: guestOf(ANNA),
      reservationId: ANNA,
    });
    const closed = await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: bot,
      reservationId: ANNA,
      kind: 'resolution',
      channel: 'chat',
    });
    expect(closed.case.nextActor).toEqual({
      kind: 'team',
      id: 'guest_comm_de_at',
      team: 'guest_comm_de_at',
      reason: 'Closed',
      dueAt: null,
      ticketId: c.id,
    });
    const other = must(
      await world.service.openFromGuestCase(guestCase({ extractionId: 'other' }), bot),
    ).case;
    const cancelled = await run(world, {
      type: 'Cancel',
      caseId: other.id,
      actor: lena,
      reason: 'dup',
    });
    expect(cancelled.case.nextActor.reason).toBe('Cancelled');
  });

  it('2. a pending handover → the receiver (team, or the named person)', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const toTeam = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'property_management_de',
      reason: 'Boiler',
    });
    expect(toTeam.case.nextActor).toMatchObject({
      kind: 'team',
      id: 'property_management_de',
      ticketId: c.id,
    });
    expect(toTeam.case.nextActor.reason).toBe(
      'Accept or decline the handover from guest comm de at: Boiler',
    );
    await run(world, {
      type: 'DeclineHandover',
      caseId: c.id,
      actor: sophie,
      ticketId: c.id,
      reason: 'GC first',
    });
    const toPerson = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'property_management_de',
      toAssignee: 'sophie.wendt',
      reason: 'Boiler',
    });
    expect(toPerson.case.nextActor).toMatchObject({ kind: 'person', id: 'sophie.wendt' });
  });

  it('2b. an escalated handover → the lead it was escalated to', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'property_management_de',
      reason: 'Boiler',
    });
    world.clock.advanceMinutes(15);
    await world.service.tickAll();
    const state = (await world.service.get(c.id)) as Case;
    expect(state.nextActor).toMatchObject({
      kind: 'person',
      id: 'jonas.albrecht',
      team: 'property_management_de',
      ticketId: c.id,
    });
    expect(state.nextActor.reason).toContain('accept it');
  });

  it('3. a shift-end prompt → the assignee: hand it over', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    world.clock.set(at('2026-11-28T14:30:00'));
    await world.service.tickAll();
    const state = (await world.service.get(c.id)) as Case;
    expect(state.nextActor).toMatchObject({
      kind: 'person',
      id: 'lena.hartmann',
      dueAt: '2026-11-28T14:00:00.000Z',
    });
    expect(state.nextActor.reason).toBe(
      'Shift ends 2026-11-28 15:00: hand this over to the next shift',
    );
  });

  it('4. an action waits for approval → the approver (team; team lead → that team; FinOps + senior → FinOps)', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    const tech = await propose(world, c, 'book_technician', 120);
    expect(tech.case.nextActor).toMatchObject({ kind: 'team', id: 'property_management_de' });
    expect(tech.case.nextActor.reason).toBe('Approve or reject book technician (one_tap)');
    await run(world, {
      type: 'RejectAction',
      caseId: c.id,
      actor: sophie,
      actionId: tech.case.actions[0]?.id ?? '',
      reason: 'x',
    });
    // Approver = the owning team and someone holds the case → that person.
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    const code = await propose(world, c, 'send_backup_key_code');
    expect(code.case.nextActor).toMatchObject({ kind: 'person', id: 'lena.hartmann' });
    await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: lena,
      actionId: code.case.actions.at(-1)?.id ?? '',
    });
    // Saturday: Guest Experience is off, so a hotel needs the PM lead.
    const hotel = await propose(world, c, 'book_hotel');
    expect(hotel.case.nextActor).toMatchObject({ kind: 'team', id: 'property_management_de' });
    expect(hotel.case.nextActor.reason).toBe(
      'The property management de lead must approve or reject book hotel',
    );
    await run(world, {
      type: 'RejectAction',
      caseId: c.id,
      actor: pmLeadBerlin,
      actionId: hotel.case.actions.at(-1)?.id ?? '',
      reason: 'x',
    });
    const big = await propose(world, c, 'offer_compensation', 900);
    expect(big.case.nextActor).toMatchObject({ kind: 'team', id: 'finops' });
    expect(big.case.nextActor.reason).toBe(
      'FinOps must approve offer compensation (then a senior)',
    );
    const half = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: nadia,
      actionId: big.case.actions.at(-1)?.id ?? '',
    });
    expect(half.case.nextActor.reason).toBe(
      'A senior must add the second approval for offer compensation',
    );
  });

  it('5. approved but waiting for owner consent → the owner (external), chased by Property Management; then the PM lead task', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    const tech = await propose(world, c, 'book_technician', 340);
    const actionId = tech.case.actions[0]?.id ?? '';
    const approved = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: sophie,
      actionId,
    });
    expect(approved.case.nextActor).toMatchObject({ kind: 'team', id: 'property_management_de' });
    expect(approved.case.nextActor.reason).toContain('Ask the owner for written consent');
    const asked = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId,
      purpose: 'repair',
      channel: 'email',
    });
    expect(asked.case.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'owner',
      team: 'property_management_de',
    });
    const away = await run(world, {
      type: 'RecordOwnerReply',
      caseId: c.id,
      actor: system,
      consentId: asked.case.ownerConsents[0]?.id ?? '',
      reply: 'out_of_office',
      channel: 'email',
      unavailableUntil: '2026-11-30T08:00:00.000Z',
    });
    expect(away.case.nextActor.reason).toContain('The owner is away until 2026-11-30 09:00');
    world.clock.advanceMinutes(60);
    await world.service.tickAll();
    const state = (await world.service.get(c.id)) as Case;
    const leadTask = state.subtickets.find((t) => t.kind === 'pm_lead_decision');
    expect(state.nextActor).toMatchObject({
      kind: 'team',
      id: 'property_management_de',
      ticketId: leadTask?.id,
    });
    expect(state.nextActor.reason).toContain('Only the property management de lead may decide');
  });

  it('6. waiting_on_guest → the guest (reservation id)', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    const waiting = await run(world, {
      type: 'ChangeStatus',
      caseId: c.id,
      actor: lena,
      to: 'waiting_on_guest',
      reason: 'Asked whether the heater works',
    });
    expect(waiting.case.nextActor).toMatchObject({
      kind: 'guest',
      id: ANNA,
      team: 'guest_comm_de_at',
      ticketId: c.id,
    });
  });

  it('7. waiting_on_external → that external party, chased by the team that owns the contact', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    await addTask(world, c, {
      externalParty: { kind: 'technician', name: 'Haustechnik Kowalczyk' },
    });
    const plan = await run(world, {
      type: 'RecordExternalReport',
      caseId: c.id,
      actor: sophie,
      party: { kind: 'technician', name: 'Haustechnik Kowalczyk' },
      outcome: { kind: 'plan', eta: '2026-11-28T15:00:00.000Z', etaPrecision: 'time' },
      text: 'Comes at 16:00',
    });
    expect(plan.case.status).toBe('waiting_on_external');
    expect(plan.case.nextActor).toEqual({
      kind: 'external_party',
      id: 'Haustechnik Kowalczyk',
      team: 'property_management_de',
      reason:
        'Waiting for Haustechnik Kowalczyk (expected 2026-11-28 16:00); property management de chases',
      dueAt: '2026-11-28T15:00:00.000Z',
      ticketId: c.id,
    });
  });

  it('7b. waiting without a report → the party behind the waiting reason', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    await run(world, {
      type: 'SetExpectedResolution',
      caseId: c.id,
      actor: lena,
      at: '2026-11-28T14:45:00.000Z',
      precision: 'time',
      waitingReason: 'cleaning',
      reason: 'Cleaner late',
    });
    const waiting = await run(world, {
      type: 'ChangeStatus',
      caseId: c.id,
      actor: lena,
      to: 'waiting_on_external',
      reason: 'Cleaning',
    });
    expect(waiting.case.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'cleaning partner',
      dueAt: '2026-11-28T14:45:00.000Z',
    });
  });

  it('8. fix_reported → Guest Communication confirms with the guest', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    await addTask(world, c, { jobId: 31360996 });
    const finished = await run(world, {
      type: 'RecordJobChange',
      caseId: c.id,
      actor: system,
      jobId: 31360996,
      change: 'finished',
    });
    expect(finished.case.status).toBe('fix_reported');
    expect(finished.case.nextActor).toMatchObject({ kind: 'team', id: 'guest_comm_de_at' });
    expect(finished.case.nextActor.reason).toBe('Confirm with the guest that it works again');
  });

  it('9. resolved_pending_guest_notice → tell the guest; then the open child; then close', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    const { taskId } = await addTask(world, c);
    const confirmed = await run(world, { type: 'ConfirmFix', caseId: c.id, actor: sophie });
    expect(confirmed.case.nextActor).toMatchObject({ kind: 'team', id: 'guest_comm_de_at' });
    expect(confirmed.case.nextActor.reason).toBe(`Tell the guest it is fixed (${ANNA})`);
    const told = await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: bot,
      reservationId: ANNA,
      kind: 'resolution',
      channel: 'chat',
    });
    // Rollup: the open subticket keeps it from closing, and it is the move now.
    expect(told.case.status).toBe('resolved_pending_guest_notice');
    expect(told.case.nextActor).toMatchObject({ id: 'property_management_de', ticketId: taskId });
    const done = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(done.case.status).toBe('closed');
  });

  it('10. a blocking child due earlier than the parent’s own deadline (or the parent has none) → that child', async () => {
    const world = await makeWorld();
    // Before the first response the case's own SLA counts: an urgent case is due 07:53.
    const fresh = await openAnna(world);
    const later = await addTask(world, fresh, { dueAt: '2026-11-28T12:00:00.000Z' });
    expect(later.c.nextActor).toMatchObject({ id: 'guest_comm_de_at', ticketId: fresh.id });
    expect(later.c.nextActor.reason).toBe('Pick up the case and answer the guest');
    const earlier = await addTask(world, later.c, { dueAt: '2026-11-28T06:00:00.000Z' });
    expect(earlier.c.blockingChild?.id).toBe(earlier.taskId);
    expect(earlier.c.nextActor).toMatchObject({
      id: 'property_management_de',
      ticketId: earlier.taskId,
    });
    // After the first response the parent has no deadline of its own: the child moves.
    const world2 = await makeWorld();
    const c = await answered(world2);
    const { c: withChild, taskId } = await addTask(world2, c);
    expect(withChild.nextActor).toMatchObject({
      kind: 'team',
      id: 'property_management_de',
      ticketId: taskId,
      reason: 'Get a technician',
    });
  });

  it('11. otherwise the assignee (person), else the owning team', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    expect(c.nextActor).toMatchObject({ kind: 'team', id: 'guest_comm_de_at', ticketId: c.id });
    const claimed = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
    });
    expect(claimed.case.nextActor).toMatchObject({
      kind: 'person',
      id: 'lena.hartmann',
      team: 'guest_comm_de_at',
      ticketId: c.id,
    });
  });
});

describe('nextActor for a subticket', () => {
  it('done / cancelled → its team; pending handover → receiver; assignee → person; else team', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const { taskId } = await addTask(world, c, { dueAt: '2026-11-28T12:00:00.000Z' });
    const st = async () => ((await world.service.get(c.id)) as Case).subtickets[0];
    expect((await st())?.nextActor).toEqual({
      kind: 'team',
      id: 'property_management_de',
      team: 'property_management_de',
      reason: 'Get a technician',
      dueAt: '2026-11-28T12:00:00.000Z',
      ticketId: taskId,
    });
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: taskId });
    expect((await st())?.nextActor).toMatchObject({ kind: 'person', id: 'sophie.wendt' });
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      reason: 'Call first',
    });
    expect((await st())?.nextActor).toMatchObject({ kind: 'team', id: 'guest_comm_de_at' });
    await run(world, { type: 'AcceptHandover', caseId: c.id, actor: lena, ticketId: taskId });
    await run(world, { type: 'CompleteSubticket', caseId: c.id, actor: lena, subticketId: taskId });
    expect((await st())?.nextActor).toMatchObject({ kind: 'team', reason: 'Done', dueAt: null });
  });

  it('blocked → whoever it waits for (owner, external party, another subticket, an approver)', async () => {
    const world = await makeWorld();
    const c = await answered(world);
    const first = await addTask(world, c);
    const second = await addTask(world, first.c, {
      kind: 'repair',
      description: 'Repair',
      blockedBy: { kind: 'subticket', ref: first.taskId },
    });
    const repair = second.c.subtickets.find((t) => t.id === second.taskId);
    expect(repair?.nextActor).toMatchObject({
      id: 'property_management_de',
      ticketId: first.taskId,
      reason: 'Blocks Repair: Get a technician',
    });
    const tech = await propose(world, second.c, 'book_technician', 120);
    const blocked = await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: second.taskId,
      blockedBy: { kind: 'action', ref: tech.case.actions[0]?.id ?? '' },
      reason: 'Needs the booking',
    });
    expect(blocked.case.subtickets.find((t) => t.id === second.taskId)?.nextActor).toMatchObject({
      kind: 'team',
      id: 'property_management_de',
      ticketId: second.taskId,
      reason: 'Approve or reject book technician (one_tap)',
    });
    const external = await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: second.taskId,
      blockedBy: { kind: 'external_party', ref: 'Vaillant hotline' },
      reason: 'Part?',
    });
    expect(external.case.subtickets.find((t) => t.id === second.taskId)?.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'Vaillant hotline',
      team: 'property_management_de',
    });
  });

  it('a needsLead subticket names the lead in the reason; pure derivation matches evolve', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const { c: state, taskId } = await addTask(world, c, { needsLead: true });
    const t = state.subtickets.find((x) => x.id === taskId);
    expect(t?.nextActor.reason).toBe(
      'Only the property management de lead may decide: Get a technician',
    );
    if (t) expect(deriveSubticketNextActor(t, state)).toEqual(t.nextActor);
    expect(deriveNextActor(state)).toEqual(state.nextActor);
  });
});

describe('nextActor is always exactly one valid actor, derived from state only', () => {
  it('every ticket and subticket in a busy world has a schema-valid nextActor; replay gives the same', async () => {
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
    must(await world.service.escalateToBuildingIncident(sarah.id, lena));
    const c = await answered(world);
    await addTask(world, c);
    await propose(world, c, 'book_technician', 340);
    world.clock.advanceMinutes(90);
    await world.service.tickAll();
    for (const t of await world.service.list()) {
      expect(NextActorSchema.safeParse(t.nextActor).success).toBe(true);
      for (const s of t.subtickets)
        expect(NextActorSchema.safeParse(s.nextActor).success).toBe(true);
      expect(replay(await world.service.history(t.id))).toEqual(t);
    }
  });
});
