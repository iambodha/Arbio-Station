import { describe, expect, it } from 'vitest';
import type { Case } from '../src/domain/case.js';
import type { CaseEvent } from '../src/domain/events.js';
import { gcLead, pmColleague, tomas } from './actors.js';
import {
  bot,
  felix,
  lastPolicy,
  lena,
  makeWorld,
  marek,
  mustFail,
  openAnna,
  pmLeadBerlin,
  policyEvents,
  run,
  sophie,
  system,
  type TestWorld,
} from './fixtures.js';

const types = (events: readonly CaseEvent[]) => events.map((e) => e.type);

const withTask = async (world: TestWorld) => {
  const c = await openAnna(world);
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
  return { c: added.case, taskId: added.case.subtickets[0]?.id ?? '' };
};

const sub = (c: Case, id: string) => c.subtickets.find((t) => t.id === id);

describe('ClaimTicket (root ticket or subticket)', () => {
  it('a member of the owning team claims; the claim is a policy decision and an event', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const root = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
    });
    expect(types(root.events)).toEqual(['PolicyEvaluated', 'TicketClaimed']);
    expect(lastPolicy(root.events)).toMatchObject({
      subject: 'claim_ticket',
      allowed: true,
      rule: 'owning_team_claims',
    });
    expect(root.case.assignee).toBe('lena.hartmann');
    const task = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
    });
    expect(sub(task.case, taskId)?.assignee).toBe('sophie.wendt');
    // Claiming what you already hold changes nothing.
    expect(
      (await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id })).events,
    ).toEqual([]);
  });

  it('another team cannot claim; a denial is a PolicyEvaluated event', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const denied = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: lena,
      ticketId: taskId,
    });
    expect(lastPolicy(denied.events)).toMatchObject({
      subject: 'claim_ticket',
      allowed: false,
      rule: 'only_owning_team_claims',
    });
    expect(sub(denied.case, taskId)?.assignee).toBeNull();
  });

  it('if someone else holds it, only a lead of the owning team may take it over', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: taskId });
    const denied = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: pmColleague,
      ticketId: taskId,
    });
    expect(lastPolicy(denied.events)).toMatchObject({ allowed: false, rule: 'already_claimed' });
    const lead = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: pmLeadBerlin,
      ticketId: taskId,
    });
    expect(lastPolicy(lead.events)).toMatchObject({ allowed: true, rule: 'lead_takes_over' });
    expect(sub(lead.case, taskId)?.assignee).toBe('jonas.albrecht');
  });

  it('unknown tickets are typed errors; bots never claim', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    expect(
      mustFail(
        await world.service.execute({
          type: 'ClaimTicket',
          caseId: c.id,
          actor: lena,
          ticketId: 'tsk-nope',
        }),
      ).code,
    ).toBe('UNKNOWN_TICKET');
    const byBot = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: bot,
      ticketId: c.id,
    });
    expect(lastPolicy(byBot.events)).toMatchObject({ allowed: false, rule: 'actor_not_allowed' });
  });

  it('nothing in a closed, cancelled or merged ticket can be claimed or handed over', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    await run(world, { type: 'Cancel', caseId: c.id, actor: lena, reason: 'Duplicate' });
    for (const ticketId of [c.id, taskId]) {
      expect(
        mustFail(
          await world.service.execute({
            type: 'ClaimTicket',
            caseId: c.id,
            actor: sophie,
            ticketId,
          }),
        ).code,
      ).toBe('CASE_IS_TERMINAL');
    }
  });
});

describe('ReleaseTicket', () => {
  it('the assignee or a lead releases; others are denied; nothing to release is a no-op', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    expect(
      (
        await run(world, {
          type: 'ReleaseTicket',
          caseId: c.id,
          actor: sophie,
          ticketId: taskId,
          reason: 'x',
        })
      ).events,
    ).toEqual([]);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: taskId });
    const denied = await run(world, {
      type: 'ReleaseTicket',
      caseId: c.id,
      actor: pmColleague,
      ticketId: taskId,
      reason: 'not mine',
    });
    expect(lastPolicy(denied.events)).toMatchObject({
      subject: 'release_ticket',
      allowed: false,
      rule: 'only_assignee_or_lead_releases',
    });
    const released = await run(world, {
      type: 'ReleaseTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      reason: 'Off to the other building',
    });
    expect(types(released.events)).toEqual(['PolicyEvaluated', 'TicketReleased']);
    expect(sub(released.case, taskId)?.assignee).toBeNull();
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: taskId });
    const byLead = await run(world, {
      type: 'ReleaseTicket',
      caseId: c.id,
      actor: pmLeadBerlin,
      ticketId: taskId,
      reason: 'Sophie is ill',
    });
    expect(sub(byLead.case, taskId)?.assignee).toBeNull();
  });
});

describe('HandOverTicket → pending → AcceptHandover / DeclineHandover', () => {
  it('a handover stays pending (owner unchanged) until the receiving team accepts', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    const handed = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'property_management_de',
      reason: 'Technician needed',
    });
    expect(types(handed.events)).toEqual(['PolicyEvaluated', 'HandoverRequested']);
    expect(handed.case.pendingHandover).toMatchObject({
      id: 'hnd-000000000001',
      fromTeam: 'guest_comm_de_at',
      fromAssignee: 'lena.hartmann',
      toTeam: 'property_management_de',
      toAssignee: null,
      requestedBy: { source: 'staff', actorId: 'lena.hartmann' },
      escalatedAt: null,
    });
    expect(handed.case.owningTeam).toBe('guest_comm_de_at');
    expect(handed.case.assignee).toBe('lena.hartmann');
    // One pending handover at a time.
    expect(
      mustFail(
        await world.service.execute({
          type: 'HandOverTicket',
          caseId: c.id,
          actor: lena,
          ticketId: c.id,
          toTeam: 'central_ops',
          reason: 'x',
        }),
      ).code,
    ).toBe('HANDOVER_ALREADY_PENDING');
    // While it is pending nobody claims it.
    const claim = await run(world, {
      type: 'ClaimTicket',
      caseId: c.id,
      actor: marek,
      ticketId: c.id,
    });
    expect(lastPolicy(claim.events)).toMatchObject({ allowed: false, rule: 'handover_pending' });
    // Only the receiving team accepts.
    const wrong = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: felix,
      ticketId: c.id,
    });
    expect(lastPolicy(wrong.events)).toMatchObject({
      subject: 'accept_handover',
      allowed: false,
      rule: 'only_receiving_team_accepts',
    });
    const accepted = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: sophie,
      ticketId: c.id,
    });
    expect(accepted.case).toMatchObject({
      owningTeam: 'property_management_de',
      assignee: 'sophie.wendt',
      pendingHandover: null,
      guestOwnerTeam: 'guest_comm_de_at',
    });
  });

  it('handed to a named person: only that person or a lead of the team accepts', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      toAssignee: 'tomas.ribeiro',
      reason: 'Call the guest at 16:00',
    });
    const other = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: lena,
      ticketId: taskId,
    });
    expect(lastPolicy(other.events)).toMatchObject({
      allowed: false,
      rule: 'only_named_person_or_lead_accepts',
    });
    const byLead = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: gcLead,
      ticketId: taskId,
    });
    // The lead confirms for the named person: Tomás is the assignee.
    expect(sub(byLead.case, taskId)).toMatchObject({
      owningTeam: 'guest_comm_de_at',
      assignee: 'tomas.ribeiro',
      pendingHandover: null,
    });
    expect(sub(byLead.case, taskId)?.handovers).toEqual([
      expect.objectContaining({ from: 'property_management_de', to: 'guest_comm_de_at' }),
    ]);
  });

  it('the receiving team may decline with a reason; the ticket stays where it was', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: taskId });
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      toTeam: 'central_ops',
      reason: 'Calendar?',
    });
    const outsider = await run(world, {
      type: 'DeclineHandover',
      caseId: c.id,
      actor: lena,
      ticketId: taskId,
      reason: 'not us',
    });
    expect(lastPolicy(outsider.events)).toMatchObject({
      subject: 'decline_handover',
      allowed: false,
      rule: 'only_receiving_team_declines',
    });
    const declined = await run(world, {
      type: 'DeclineHandover',
      caseId: c.id,
      actor: felix,
      ticketId: taskId,
      reason: 'No calendar problem: this is a repair',
    });
    expect(
      declined.events.at(-1)?.type === 'HandoverDeclined' && declined.events.at(-1),
    ).toMatchObject({ payload: { reason: 'No calendar problem: this is a repair' } });
    expect(sub(declined.case, taskId)).toMatchObject({
      owningTeam: 'property_management_de',
      assignee: 'sophie.wendt',
      pendingHandover: null,
    });
    expect(
      mustFail(
        await world.service.execute({
          type: 'AcceptHandover',
          caseId: c.id,
          actor: felix,
          ticketId: taskId,
        }),
      ).code,
    ).toBe('NO_PENDING_HANDOVER');
  });

  it('only the owning team (or the system) hands over; the named person must be in the target team', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const outsider = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      reason: 'I take it',
    });
    expect(lastPolicy(outsider.events)).toMatchObject({
      subject: 'hand_over',
      allowed: false,
      rule: 'only_owning_team_hands_over',
    });
    const wrongPerson = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: sophie,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      toAssignee: 'felix.brandt',
      reason: 'x',
    });
    expect(lastPolicy(wrongPerson.events)).toMatchObject({
      allowed: false,
      rule: 'assignee_not_in_team',
    });
    const bySystem = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: system,
      ticketId: taskId,
      toTeam: 'guest_comm_de_at',
      reason: 'Routing',
    });
    expect(sub(bySystem.case, taskId)?.pendingHandover?.requestedBy).toEqual({
      source: 'system',
      actorId: null,
    });
  });

  it('within one team: to a named colleague, or to the next shift when someone holds it', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    expect(
      mustFail(
        await world.service.execute({
          type: 'HandOverTicket',
          caseId: c.id,
          actor: lena,
          ticketId: c.id,
          toTeam: 'guest_comm_de_at',
          reason: 'x',
        }),
      ).code,
    ).toBe('VALIDATION_FAILED');
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    const toShift = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'guest_comm_de_at',
      reason: 'Shift ends',
    });
    expect(toShift.case.pendingHandover?.toAssignee).toBeNull();
    const accepted = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: tomas,
      ticketId: c.id,
    });
    expect(accepted.case.assignee).toBe('tomas.ribeiro');
  });

  it('the deprecated HandOverTask starts the same pending handover (TaskHandedOver is no longer written)', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: { kind: 'organise_technician', owningTeam: 'guest_comm_de_at', description: 'x' },
    });
    const taskId = added.case.subtickets[0]?.id ?? '';
    const handed = await run(world, {
      type: 'HandOverTask',
      caseId: c.id,
      actor: lena,
      subticketId: taskId,
      toTeam: 'property_management_de',
      reason: 'Technicians are PM',
    });
    expect(types(handed.events)).toEqual(['PolicyEvaluated', 'HandoverRequested']);
    expect(sub(handed.case, taskId)?.owningTeam).toBe('guest_comm_de_at');
    const history = await world.service.history(c.id);
    expect(types(history)).not.toContain('TaskHandedOver');
  });

  it('every ownership decision, allowed or denied, is in the audit log', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: sophie, ticketId: c.id });
    await run(world, { type: 'ClaimTicket', caseId: c.id, actor: lena, ticketId: c.id });
    await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: c.id,
      toTeam: 'property_management_de',
      reason: 'x',
    });
    await run(world, { type: 'AcceptHandover', caseId: c.id, actor: sophie, ticketId: c.id });
    const audit = policyEvents(await world.service.history(c.id)).map((e) => [
      e.payload.subject,
      e.payload.allowed,
      e.actorId,
    ]);
    expect(audit).toEqual([
      ['claim_ticket', false, 'sophie.wendt'],
      ['claim_ticket', true, 'lena.hartmann'],
      ['hand_over', true, 'lena.hartmann'],
      ['accept_handover', true, 'sophie.wendt'],
    ]);
  });
});
