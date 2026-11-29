import { describe, expect, it } from 'vitest';
import { decodeBlockReason, encodeBlockReason } from '../src/core/blockers.js';
import type { Case } from '../src/domain/case.js';
import type { CaseEvent } from '../src/domain/events.js';
import { closeBlockers } from '../src/domain/status.js';
import { executionProof } from './execution-proof.js';
import {
  bot,
  lastPolicy,
  lena,
  makeWorld,
  mustFail,
  openAnna,
  pmLeadBerlin,
  run,
  sophie,
  system,
  type TestWorld,
} from './fixtures.js';

const types = (events: readonly CaseEvent[]) => events.map((e) => e.type);

/** Anna's case with one Property Management subticket. */
const withTask = async (world: TestWorld, extra: Record<string, unknown> = {}) => {
  const c = await openAnna(world);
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
  const task = added.case.subtickets[0];
  if (!task) throw new Error('subticket missing');
  return { c: added.case, taskId: task.id };
};

const sub = (c: Case, id: string) => c.subtickets.find((t) => t.id === id);

describe('subticket lifecycle: open → in_progress → done, ⇄ blocked, → cancelled', () => {
  it('Start moves open → in_progress and the starter (owning team) claims unassigned work', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const started = await run(world, {
      type: 'StartSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(types(started.events)).toEqual(['SubticketStatusChanged', 'TicketClaimed']);
    expect(
      started.events[0]?.type === 'SubticketStatusChanged' && started.events[0].payload,
    ).toMatchObject({ from: 'open', to: 'in_progress' });
    expect(sub(started.case, taskId)).toMatchObject({
      status: 'in_progress',
      assignee: 'sophie.wendt',
    });
    // Starting again is a no-op.
    const again = await run(world, {
      type: 'StartSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(again.events).toEqual([]);
  });

  it('only the owning team (or the system) may start or block a subticket: a denial is an event', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const start = await run(world, {
      type: 'StartSubticket',
      caseId: c.id,
      actor: lena,
      subticketId: taskId,
    });
    expect(lastPolicy(start.events)).toMatchObject({
      allowed: false,
      rule: 'only_owning_team_starts',
    });
    expect(sub(start.case, taskId)?.status).toBe('open');
    const block = await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: lena,
      subticketId: taskId,
      blockedBy: { kind: 'external_party', ref: 'Haustechnik Kowalczyk' },
      reason: 'Waiting for a call back',
    });
    expect(lastPolicy(block.events)).toMatchObject({
      allowed: false,
      rule: 'only_owning_team_blocks',
    });
    // A bot may not even send the command.
    const byBot = await run(world, {
      type: 'StartSubticket',
      caseId: c.id,
      actor: bot,
      subticketId: taskId,
    });
    expect(lastPolicy(byBot.events)).toMatchObject({ allowed: false, rule: 'actor_not_allowed' });
  });

  it('Block records the blocker; Start clears it; the same block twice adds nothing', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const blockCmd = {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
      blockedBy: { kind: 'external_party', ref: 'Haustechnik "Kowalczyk" GmbH' },
      reason: 'Waiting for a call back',
    } as const;
    const blocked = await run(world, blockCmd);
    expect(sub(blocked.case, taskId)).toMatchObject({
      status: 'blocked',
      blockedBy: { kind: 'external_party', ref: 'Haustechnik "Kowalczyk" GmbH' },
    });
    expect((await run(world, blockCmd)).events).toEqual([]);
    const started = await run(world, {
      type: 'StartSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(sub(started.case, taskId)).toMatchObject({ status: 'in_progress', blockedBy: null });
  });

  it('a blocker must exist; unknown or finished subtickets are typed errors', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const block = (blockedBy: { kind: 'owner_consent' | 'subticket' | 'action'; ref: string }) =>
      world.service.execute({
        type: 'BlockSubticket',
        caseId: c.id,
        actor: sophie,
        subticketId: taskId,
        blockedBy,
        reason: 'x',
      });
    expect(mustFail(await block({ kind: 'owner_consent', ref: 'cns-x' })).code).toBe(
      'UNKNOWN_CONSENT',
    );
    expect(mustFail(await block({ kind: 'action', ref: 'act-x' })).code).toBe('UNKNOWN_ACTION');
    expect(mustFail(await block({ kind: 'subticket', ref: taskId })).code).toBe(
      'INVALID_TRANSITION',
    );
    expect(
      mustFail(
        await world.service.execute({
          type: 'StartSubticket',
          caseId: c.id,
          actor: sophie,
          subticketId: 'tsk-nope',
        }),
      ).code,
    ).toBe('UNKNOWN_SUBTICKET');
    await run(world, {
      type: 'CancelSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
      reason: 'x',
    });
    expect(
      mustFail(
        await world.service.execute({
          type: 'StartSubticket',
          caseId: c.id,
          actor: sophie,
          subticketId: taskId,
        }),
      ).code,
    ).toBe('SUBTICKET_NOT_OPEN');
  });

  it('Complete and Cancel work from any open status (blocked and in_progress included)', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
      blockedBy: { kind: 'external_party', ref: 'Kowalczyk' },
      reason: 'no answer',
    });
    const done = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
      outcome: 'Booked anyway',
    });
    expect(sub(done.case, taskId)).toMatchObject({ status: 'done', blockedBy: null });
    const second = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: { kind: 'other', owningTeam: 'guest_comm_de_at', description: 'Call guest' },
    });
    const secondId = second.case.subtickets[1]?.id ?? '';
    await run(world, { type: 'StartSubticket', caseId: c.id, actor: lena, subticketId: secondId });
    const cancelled = await run(world, {
      type: 'CancelSubticket',
      caseId: c.id,
      actor: lena,
      subticketId: secondId,
      reason: 'Guest called us',
    });
    expect(sub(cancelled.case, secondId)?.status).toBe('cancelled');
    expect(closeBlockers(cancelled.case)).not.toContain('open_subtickets');
  });

  it('work that waits for something is born blocked', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world, {
      blockedBy: { kind: 'external_party', ref: 'Kowalczyk' },
    });
    expect(sub(c, taskId)).toMatchObject({
      status: 'blocked',
      blockedBy: { kind: 'external_party', ref: 'Kowalczyk' },
    });
  });

  it('only the lead of the owning team completes a needsLead subticket', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world, { needsLead: true });
    const denied = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(lastPolicy(denied.events)).toMatchObject({ allowed: false, rule: 'needs_team_lead' });
    const done = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: pmLeadBerlin,
      subticketId: taskId,
    });
    expect(lastPolicy(done.events)).toMatchObject({ allowed: true, rule: 'team_lead_decides' });
    expect(sub(done.case, taskId)?.status).toBe('done');
  });

  it('a subticket keeps its own SLA while blocked (tick)', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world, {
      priority: 'high',
      blockedBy: { kind: 'external_party', ref: 'Kowalczyk' },
    });
    world.clock.advanceMinutes(121);
    const events = await world.service.tickAll();
    expect(
      events.some(
        (e) => e.caseId === c.id && e.type === 'SlaBreached' && e.payload.subticketId === taskId,
      ),
    ).toBe(true);
  });
});

describe('unblocking when the blocker resolves', () => {
  const consentCase = async (world: TestWorld) => {
    const c = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 340,
      reason: 'today',
    });
    const actionId = proposed.case.actions[0]?.id ?? '';
    const asked = await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId,
      purpose: 'repair 340 EUR',
      channel: 'email',
    });
    const consentId = asked.case.ownerConsents[0]?.id ?? '';
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: sophie,
      subticket: {
        kind: 'repair',
        owningTeam: 'property_management_de',
        description: 'Repair the boiler',
        blockedBy: { kind: 'owner_consent', ref: consentId },
      },
    });
    return { c, actionId, consentId, taskId: added.case.subtickets.at(-1)?.id ?? '' };
  };

  it('written owner consent unblocks the work', async () => {
    const world = await makeWorld();
    const { c, consentId, taskId } = await consentCase(world);
    const granted = await run(world, {
      type: 'RecordOwnerReply',
      caseId: c.id,
      actor: sophie,
      consentId,
      reply: 'granted',
      channel: 'email',
    });
    expect(sub(granted.case, taskId)).toMatchObject({ status: 'open', blockedBy: null });
  });

  it('a phone "yes" does not unblock it', async () => {
    const world = await makeWorld();
    const { c, consentId, taskId } = await consentCase(world);
    const phone = await run(world, {
      type: 'RecordOwnerReply',
      caseId: c.id,
      actor: sophie,
      consentId,
      reply: 'granted',
      channel: 'phone',
    });
    expect(sub(phone.case, taskId)?.status).toBe('blocked');
  });

  it('the PM lead override (after 60 min) unblocks it', async () => {
    const world = await makeWorld();
    const { c, consentId, taskId } = await consentCase(world);
    world.clock.advanceMinutes(60);
    const overridden = await run(world, {
      type: 'OverrideOwnerConsent',
      caseId: c.id,
      actor: pmLeadBerlin,
      consentId,
      reason: 'Child, 15 degrees',
    });
    expect(sub(overridden.case, taskId)).toMatchObject({ status: 'open', blockedBy: null });
  });

  it('a finished blocking subticket, an executed action and an external answer unblock their work', async () => {
    const world = await makeWorld();
    const { c, taskId } = await withTask(world);
    const other = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: sophie,
      subticket: {
        kind: 'repair',
        owningTeam: 'property_management_de',
        description: 'Repair after the visit',
        blockedBy: { kind: 'subticket', ref: taskId },
      },
    });
    const repairId = other.case.subtickets[1]?.id ?? '';
    const done = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: taskId,
    });
    expect(sub(done.case, repairId)?.status).toBe('open');

    const tip = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'share_self_help_tip',
      reason: 'heater',
    });
    const tipId = tip.case.actions.at(-1)?.id ?? '';
    await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: repairId,
      blockedBy: { kind: 'action', ref: tipId },
      reason: 'Tip first',
    });
    const executed = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(system),
      caseId: c.id,
      actor: system,
      actionId: tipId,
    });
    expect(sub(executed.case, repairId)?.status).toBe('open');

    await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId: repairId,
      blockedBy: { kind: 'external_party', ref: 'Kowalczyk' },
      reason: 'Waiting for a call back',
    });
    const answered = await run(world, {
      type: 'RecordExternalReport',
      caseId: c.id,
      actor: sophie,
      party: { kind: 'technician', name: 'Kowalczyk' },
      outcome: { kind: 'info' },
      text: 'Called back',
    });
    expect(sub(answered.case, repairId)?.status).toBe('open');
  });
});

describe('blocker codec (SubticketStatusChanged.reason until the payload has blockedBy)', () => {
  it('round-trips refs with spaces and quotes and keeps the human text', () => {
    const reason = encodeBlockReason(
      { kind: 'external_party', ref: 'HV "Brandl": Notdienst' },
      'No plan yet',
    );
    expect(reason).toBe('blocked by external_party "HV \\"Brandl\\": Notdienst": No plan yet');
    expect(decodeBlockReason(reason)).toEqual({
      blocker: { kind: 'external_party', ref: 'HV "Brandl": Notdienst' },
      text: 'No plan yet',
    });
    expect(decodeBlockReason('Started')).toBeNull();
  });
});
