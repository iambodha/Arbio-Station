import { describe, expect, it } from 'vitest';
import { decide } from '../src/core/decide.js';
import { replay } from '../src/core/evolve.js';
import { CaseStatusSchema } from '../src/domain/enums.js';
import { GuestCaseInputSchema } from '../src/domain/guest-case.js';
import { canTransition, STATUS_TRANSITIONS } from '../src/domain/status.js';
import { executionProof } from './execution-proof.js';
import {
  bot,
  decideContext,
  guestCase,
  guestOf,
  lena,
  makeWorld,
  must,
  mustFail,
  openAnna,
  run,
  sophie,
  system,
} from './fixtures.js';

describe('opening a case from a GuestCase', () => {
  it('opens with Guest Communication as guest owner, safety floors and SLA from the report time', async () => {
    const world = await makeWorld();
    const c = await openAnna(world, { suggestedPriority: 'medium' });
    expect(c.status).toBe('open');
    expect(c.guestOwnerTeam).toBe('guest_comm_de_at');
    expect(c.owningTeam).toBe('guest_comm_de_at');
    expect(c.scope).toBe('unit');
    expect(c.refs).toEqual({
      reservationIds: ['rsv-3eeb36b503f1'],
      unitIds: ['unt-a80ad179fd0b'],
      buildingId: 'bld-650cdd7b0c00',
      propertyId: 'prp-0efd576848a5',
    });
    // heating + small child → urgent, whatever the extraction suggested
    expect(c.priority).toBe('urgent');
    // urgent = 5 minutes from when the guest reported it (07:48)
    expect(c.dueAt).toBe('2026-11-28T06:53:00.000Z');
    expect(c.waitingOn).toBe('team');
    expect(c.guestFacingStatus).toBe('received');
  });

  it('rejects untrusted fields: the extraction cannot set tiers, approvals or teams', () => {
    const tampered = { ...guestCase(), tier: 'safe_auto', owningTeam: 'finops' };
    expect(GuestCaseInputSchema.safeParse(tampered).success).toBe(false);
  });

  it('rejects a unit that does not belong to the reservation', async () => {
    const world = await makeWorld();
    const error = mustFail(
      await world.service.openFromGuestCase(guestCase({ unitId: 'unt-6afae923ccc8' }), bot),
    );
    expect(error.code).toBe('FACT_MISMATCH');
  });

  it('is idempotent per extractionId', async () => {
    const world = await makeWorld();
    const input = guestCase();
    const first = must(await world.service.openFromGuestCase(input, bot));
    const second = must(await world.service.openFromGuestCase(input, bot));
    expect(second.case.id).toBe(first.case.id);
    expect(await world.service.list()).toHaveLength(1);
  });
});

describe('facts: latest wins, history kept', () => {
  it('applies a corrected GuestCase, keeps every revision and never lowers priority', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const correction = guestCase({
      extractionId: 'ext-correction',
      summary: 'Heater only warms the living room. Son has a runny nose.',
      suggestedPriority: 'low',
      guestRequests: [{ kind: 'hotel', detail: 'tonight' }],
    });
    const after = (
      await run(world, { type: 'UpdateFacts', caseId: c.id, actor: bot, guestCase: correction })
    ).case;
    expect(after.facts?.summary).toContain('runny nose');
    expect(after.factsHistory).toHaveLength(2);
    expect(after.factsHistory[1]?.changed).toEqual(
      expect.arrayContaining(['summary', 'guestRequests']),
    );
    expect(after.priority).toBe('urgent');
    // same extraction again: no new events
    const again = await run(world, {
      type: 'UpdateFacts',
      caseId: c.id,
      actor: bot,
      guestCase: correction,
    });
    expect(again.events).toHaveLength(0);
  });
});

describe('state machine', () => {
  it('every status in the table is a known status and terminal statuses lead nowhere', () => {
    for (const [from, tos] of Object.entries(STATUS_TRANSITIONS)) {
      expect(CaseStatusSchema.options).toContain(from);
      for (const to of tos) expect(CaseStatusSchema.options).toContain(to);
    }
    expect(STATUS_TRANSITIONS.cancelled).toEqual([]);
    expect(STATUS_TRANSITIONS.merged).toEqual([]);
    expect(canTransition('closed', 'in_progress')).toBe(true);
    expect(canTransition('in_progress', 'closed')).toBe(false);
  });

  it('returns a typed error for an invalid transition and writes nothing', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const error = mustFail(
      await world.service.execute({
        type: 'ChangeStatus',
        caseId: c.id,
        actor: lena,
        to: 'closed',
        reason: 'done?',
      }),
    );
    expect(error.code).toBe('INVALID_TRANSITION');
    expect((await world.service.get(c.id))?.version).toBe(c.version);
  });

  it('closes only when the fix is confirmed AND the guest was told', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'ChangeStatus',
      caseId: c.id,
      actor: lena,
      to: 'in_progress',
      reason: 'on it',
    });
    // A refund alone does not close a case.
    const refund = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: lena,
      actionType: 'refund',
      amountEur: 50,
      reason: 'goodwill',
    });
    const refundId = refund.case.actions[0]?.id ?? '';
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: lena, actionId: refundId });
    await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(lena),
      caseId: c.id,
      actor: lena,
      actionId: refundId,
    });
    expect((await world.service.get(c.id))?.status).toBe('in_progress');

    const confirmed = await run(world, {
      type: 'ConfirmFix',
      caseId: c.id,
      actor: sophie,
      note: 'Boiler runs',
    });
    expect(confirmed.case.status).toBe('resolved_pending_guest_notice');
    const blocked = mustFail(
      await world.service.execute({
        type: 'ChangeStatus',
        caseId: c.id,
        actor: lena,
        to: 'closed',
        reason: 'fixed',
      }),
    );
    expect(blocked.code).toBe('CLOSE_GUARD_FAILED');
    expect(blocked.details?.blockers).toEqual(['guest_not_told:rsv-3eeb36b503f1']);

    const told = await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: bot,
      reservationId: 'rsv-3eeb36b503f1',
      kind: 'resolution',
      channel: 'chat',
    });
    expect(told.case.status).toBe('closed');
    expect(told.case.waitingOn).toBe('none');
  });

  it('a bot can never confirm a fix, and a finished job only reports it', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const denied = await run(world, { type: 'ConfirmFix', caseId: c.id, actor: bot });
    expect(denied.case.fix.confirmedAt).toBeNull();
    expect(denied.events[0]?.type).toBe('PolicyEvaluated');

    await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: sophie,
      subticket: {
        kind: 'repair',
        owningTeam: 'property_management_de',
        description: 'Fix boiler',
        jobId: 31360996,
      },
    });
    const finished = await run(world, {
      type: 'RecordJobChange',
      caseId: c.id,
      actor: system,
      jobId: 31360996,
      change: 'finished',
    });
    expect(finished.case.status).toBe('fix_reported');
    expect(finished.case.fix.confirmedAt).toBeNull();
    // the guest says it is still cold → reopen
    const reopened = await run(world, {
      type: 'GuestReportsStillBroken',
      caseId: c.id,
      actor: guestOf('rsv-3eeb36b503f1'),
      reservationId: 'rsv-3eeb36b503f1',
      text: 'F.28 again',
    });
    expect(reopened.case.status).toBe('in_progress');
    expect(reopened.events.map((e) => e.type)).toContain('CaseReopened');
  });

  it('a move closes only when the guest confirms; no answer is not a yes', async () => {
    const world = await makeWorld();
    const c = await openAnna(world, { category: 'relocation' });
    const error = mustFail(
      await world.service.execute({ type: 'ConfirmFix', caseId: c.id, actor: lena }),
    );
    expect(error.code).toBe('GUEST_CONFIRMATION_REQUIRED');
    const accepted = await run(world, {
      type: 'GuestAnswers',
      caseId: c.id,
      actor: guestOf('rsv-3eeb36b503f1'),
      reservationId: 'rsv-3eeb36b503f1',
      answer: 'accepts',
    });
    expect(accepted.case.status).toBe('resolved_pending_guest_notice');
    expect(accepted.case.fix.confirmedBy).toBe('guest');
  });

  it('a guest can only speak for their own reservation', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const error = mustFail(
      await world.service.execute({
        type: 'GuestReportsFixed',
        caseId: c.id,
        actor: guestOf('rsv-03585cf0370c'),
        reservationId: 'rsv-3eeb36b503f1',
      }),
    );
    expect(error.code).toBe('FORBIDDEN');
  });

  it('a safety case reported fixed by the guest stays in fix_reported until staff confirms', async () => {
    const world = await makeWorld();
    const safety = await openAnna(world, {
      category: 'safety',
      title: 'Smoke detector beeping in bedroom',
    });
    const guestReported = await run(world, {
      type: 'GuestReportsFixed',
      caseId: safety.id,
      actor: guestOf('rsv-3eeb36b503f1'),
      reservationId: 'rsv-3eeb36b503f1',
      text: 'Stopped beeping after wrapping it',
    });
    expect(guestReported.case.status).toBe('fix_reported');
    expect(guestReported.case.fix.reportedAt).not.toBeNull();
    expect(guestReported.case.fix.confirmedAt).toBeNull();
    expect(guestReported.case.fix.confirmedBy).toBeNull();
    expect(guestReported.events.map((e) => e.type)).toContain('FixReported');
    expect(guestReported.events.map((e) => e.type)).not.toContain('FixConfirmed');

    // Guest resolution notice alone cannot close an unconfirmed safety case.
    const prematureNotice = await run(world, {
      type: 'RecordGuestNotified',
      caseId: safety.id,
      actor: bot,
      reservationId: 'rsv-3eeb36b503f1',
      kind: 'resolution',
      channel: 'chat',
    });
    expect(prematureNotice.case.status).toBe('fix_reported');

    const staffConfirmed = await run(world, {
      type: 'ConfirmFix',
      caseId: safety.id,
      actor: sophie,
      note: 'Detector replaced and tested on site',
    });
    expect(staffConfirmed.case.status).toBe('resolved_pending_guest_notice');
    expect(staffConfirmed.case.fix.confirmedBy).toBe('staff');

    const closed = await run(world, {
      type: 'RecordGuestNotified',
      caseId: safety.id,
      actor: bot,
      reservationId: 'rsv-3eeb36b503f1',
      kind: 'resolution',
      channel: 'chat',
    });
    expect(closed.case.status).toBe('closed');
  });
});

describe('cancel and guarded targets', () => {
  it('merged, cancelled and resolved need their own commands; Cancel is terminal', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    for (const to of ['merged', 'cancelled', 'resolved_pending_guest_notice'] as const) {
      const e = mustFail(
        await world.service.execute({
          type: 'ChangeStatus',
          caseId: c.id,
          actor: lena,
          to,
          reason: 'x',
        }),
      );
      expect(e.code).toBe('INVALID_TRANSITION');
    }
    const cancelled = await run(world, {
      type: 'Cancel',
      caseId: c.id,
      actor: lena,
      reason: 'Duplicate of another case',
    });
    expect(cancelled.case.status).toBe('cancelled');
    expect(cancelled.case.waitingOn).toBe('none');
    const after = mustFail(
      await world.service.execute({
        type: 'OpenSubticket',
        caseId: c.id,
        actor: lena,
        subticket: { kind: 'other', owningTeam: 'guest_comm_de_at', description: 'x' },
      }),
    );
    expect(after.code).toBe('CASE_IS_TERMINAL');
    expect(
      mustFail(
        await world.service.execute({ type: 'Reopen', caseId: c.id, actor: lena, reason: 'x' }),
      ).code,
    ).toBe('NOTHING_TO_REOPEN');
  });

  it('a closed case can be reopened', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'GuestReportsFixed',
      caseId: c.id,
      actor: guestOf('rsv-3eeb36b503f1'),
      reservationId: 'rsv-3eeb36b503f1',
    });
    const closed = await run(world, {
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: bot,
      reservationId: 'rsv-3eeb36b503f1',
      kind: 'resolution',
      channel: 'chat',
    });
    expect(closed.case.status).toBe('closed');
    const reopened = await run(world, {
      type: 'Reopen',
      caseId: c.id,
      actor: lena,
      reason: 'F.28 is back',
    });
    expect(reopened.case.status).toBe('in_progress');
    expect(reopened.case.fix.confirmedAt).toBeNull();
  });
});

describe('tasks', () => {
  it('hands work to a team, not a person; Guest Communication stays guest owner', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'guest_comm_de_at',
        description: 'Find a technician',
      },
    });
    const subticketId = added.case.subtickets[0]?.id ?? '';
    const handed = await run(world, {
      type: 'HandOverTicket',
      caseId: c.id,
      actor: lena,
      ticketId: subticketId,
      toTeam: 'property_management_de',
      reason: 'Technicians are PM',
    });
    // Pending until the receiving team accepts it.
    expect(handed.case.subtickets[0]?.owningTeam).toBe('guest_comm_de_at');
    expect(handed.case.subtickets[0]?.pendingHandover?.toTeam).toBe('property_management_de');
    const accepted = await run(world, {
      type: 'AcceptHandover',
      caseId: c.id,
      actor: sophie,
      ticketId: subticketId,
    });
    const task = accepted.case.subtickets[0];
    expect(task?.owningTeam).toBe('property_management_de');
    expect(task?.handovers).toHaveLength(1);
    expect(accepted.case.guestOwnerTeam).toBe('guest_comm_de_at');
    const done = await run(world, {
      type: 'CompleteSubticket',
      caseId: c.id,
      actor: sophie,
      subticketId,
      outcome: 'Booked',
    });
    expect(done.case.subtickets[0]?.status).toBe('done');
    expect(
      mustFail(
        await world.service.execute({
          type: 'CompleteSubticket',
          caseId: c.id,
          actor: sophie,
          subticketId,
        }),
      ).code,
    ).toBe('SUBTICKET_NOT_OPEN');
  });
});

describe('decide / evolve / replay', () => {
  it('replay(events) rebuilds exactly the stored state', async () => {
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
      type: 'AddInternalNote',
      caseId: c.id,
      actor: lena,
      text: 'Heater in hallway cupboard',
    });
    const events = await world.service.history(c.id);
    expect(replay(events)).toEqual(await world.service.get(c.id));
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  });

  it('is deterministic: same commands, same clock, same ids → identical events', async () => {
    const runOnce = async () => {
      const world = await makeWorld();
      const c = await openAnna(world, { extractionId: 'fixed-id' });
      world.clock.advanceMinutes(3);
      await run(world, { type: 'AddInternalNote', caseId: c.id, actor: lena, text: 'note' });
      world.clock.advanceMinutes(30);
      await world.service.tickAll();
      return world.service.history(c.id);
    };
    expect(await runOnce()).toEqual(await runOnce());
  });

  it('decide is all-or-nothing: an error yields no events', async () => {
    const ctx = await decideContext();
    const opened = decide(
      {
        type: 'OpenCaseFromGuestCase',
        caseId: 'cas-000000000001',
        actor: bot,
        guestCase: GuestCaseInputSchema.parse(guestCase()),
      },
      null,
      ctx,
    );
    const state = replay(must(opened));
    const result = decide(
      { type: 'ChangeStatus', caseId: 'cas-000000000001', actor: lena, to: 'merged', reason: 'x' },
      state,
      ctx,
    );
    expect(result.ok).toBe(false);
  });
});
