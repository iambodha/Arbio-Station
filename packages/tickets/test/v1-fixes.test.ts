import { describe, expect, it } from 'vitest';
import { buildDecisionCards, decisionToCommands } from '../src/agent/cards.js';
import { mapIntent } from '../src/agent/intents.js';
import { defaultConfig } from '../src/config/index.js';
import { redactText } from '../src/core/redact.js';
import type { StaffActor } from '../src/domain/common.js';
import { closeBlockers } from '../src/domain/status.js';
import { guestQuestionOf } from '../src/guest-view/question.js';
import { InMemoryJobPlan } from '../src/jobs/job-plan.js';
import { CaseService } from '../src/service/case-service.js';
import { SequentialIdGenerator } from '../src/shared/ids.js';
import { intent, plannerInput } from './agent/agent-fixtures.js';
import {
  bot,
  felix,
  guestCase,
  guestOf,
  lena,
  makeWorld,
  must,
  mustFail,
  openAnna,
  run,
} from './fixtures.js';

const ANNA = 'rsv-3eeb36b503f1';

describe('bug #3: an approval outside your authority never rewrites the action', () => {
  it('a Central Ops member approving with 600 EUR is denied and the amount stays', async () => {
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
    const r = await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: felix,
      actionId: id,
      amountEur: 600,
    });
    expect(r.events.map((e) => e.type)).toEqual(['PolicyEvaluated']);
    expect(r.case.actions[0]?.amount?.amount).toBe(80);
    expect(r.case.actions[0]?.requiredApprover).toEqual({ kind: 'team', team: 'guest_comm_de_at' });
  });
});

describe('bug #4: edit paths cannot reach Object.prototype', () => {
  it('__proto__, constructor and prototype segments are refused', async () => {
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
      viewer: lena as StaffActor,
      data: world.service.data,
      now: world.clock.now(),
    }).find((k) => k.ticketId === c.id);
    if (!card) throw new Error('no card');
    for (const path of [
      'steps.0.__proto__.polluted',
      'steps.0.constructor.prototype.polluted',
      'steps.0.params.__proto__',
    ]) {
      const r = decisionToCommands(
        {
          id: 'dec-1',
          cardId: card.id,
          ticketId: card.ticketId,
          subject: card.subject,
          outcome: 'edit',
          optionId: null,
          edits: [{ path, from: null, to: 'yes' }],
          reason: null,
          actionType: null,
          correction: null,
          decidedBy: 'lena.hartmann',
          decidedAt: '2026-11-28T09:00:00.000Z',
        },
        card,
        { tickets, actor: lena as StaffActor, ids: world.ids, now: world.clock.now() },
      );
      expect(mustFail(r).code, path).toBe('INVALID_DECISION');
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('bug #5: a bot can never confirm a fix or a move', () => {
  it('a relayed "it works" moves to fix_reported and asks the guest', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const r = await run(world, {
      type: 'GuestReportsFixed',
      caseId: c.id,
      actor: bot,
      reservationId: ANNA,
    });
    expect(r.case.fix.confirmedAt).toBeNull();
    expect(r.case.status).toBe('fix_reported');
    expect(guestQuestionOf(r.case, ANNA, 'en')?.kind).toBe('confirm_fixed');
    // The guest themselves confirms in the app.
    const confirmed = await run(world, {
      type: 'GuestReportsFixed',
      caseId: c.id,
      actor: guestOf(ANNA),
      reservationId: ANNA,
    });
    expect(confirmed.case.fix.confirmedBy).toBe('guest');
    expect(guestQuestionOf(confirmed.case, ANNA, 'en')).toBeNull();
  });

  it('a bot relaying "yes, I move" records the answer but confirms nothing', async () => {
    const world = await makeWorld();
    const c = await openAnna(world, { category: 'relocation', title: 'Move' });
    const r = await run(world, {
      type: 'GuestAnswers',
      caseId: c.id,
      actor: bot,
      reservationId: ANNA,
      answer: 'accepts',
    });
    expect(r.events.map((e) => e.type)).toContain('GuestAnswered');
    expect(r.events.map((e) => e.type)).not.toContain('FixConfirmed');
  });
});

describe('bug #8: redaction keeps years, postcodes and amounts', () => {
  it('only announced or keypad codes become [code]', () => {
    expect(redactText('Fibre outage in 12047 since November 2026, refund 1200 EUR')).toBe(
      'Fibre outage in 12047 since November 2026, refund 1200 EUR',
    );
    expect(redactText('The door code is 4242. Job 31961140 at 15:00')).toBe(
      'The door code is [code]. Job 31961140 at 15:00',
    );
    expect(redactText('Türcode: 0815, Schlüsselbox 7788')).toBe(
      'Türcode: [code], Schlüsselbox [code]',
    );
    expect(redactText('type 9911# at the door')).toBe('type [code] at the door');
  });

  it('names with non-ASCII letters at the edges are matched', () => {
    expect(redactText('Özil called, then Zoë and Øyvind.', ['Özil', 'Zoë', 'Øyvind'])).toBe(
      'the guest called, then the guest and the guest.',
    );
    // A name inside a longer word is not a match.
    expect(redactText('Annabelle', ['Anna'])).toBe('Annabelle');
  });

  it('every free-text field of a command is cleaned', async () => {
    const world = await makeWorld();
    const guest = world.service.data.reservation(ANNA)?.guest;
    if (!guest) throw new Error('no guest');
    const c = await openAnna(world);
    await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'repair',
        owningTeam: 'property_management_de',
        description: `Call ${guest.fullName} at +49 151 2345 6789`,
      },
    });
    await run(world, {
      type: 'RaiseWarning',
      caseId: c.id,
      actor: lena,
      code: 'x',
      message: `key box code 4711 for ${guest.firstName}`,
      dueAt: null,
      ref: null,
    });
    await run(world, {
      type: 'ChangePriority',
      caseId: c.id,
      actor: lena,
      priority: 'urgent',
      reason: `${guest.lastName} is cold`,
      reasons: [`${guest.fullName} has a baby`],
    });
    await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: lena,
      actionType: 'create_job',
      params: { jobType: 'repair', name: `Visit ${guest.fullName}, code 5566` },
      reason: 'repair',
    });
    const stored = JSON.stringify(await world.service.history(c.id));
    for (const s of [guest.fullName, guest.lastName, '2345 6789', '4711', '5566']) {
      expect(stored).not.toContain(s);
    }
  });
});

describe('bug #9: actions that can never execute do not block closing', () => {
  it('a proposed resend_access_code is not a pending action', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const r = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'resend_access_code',
      params: { reservationId: ANNA },
      reason: 'guest asked again',
    });
    expect(r.case.actions[0]?.state).toBe('proposed');
    expect(closeBlockers(r.case)).not.toContain('pending_actions');
  });
});

describe('terminal-state guards (Step 5 §7.3 #8)', () => {
  it('no approval, execution, dispute or notice on a cancelled case', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'offer_compensation',
      amountEur: 50,
      params: {},
      reason: 'x',
    });
    const id = p.case.actions[0]?.id ?? '';
    await run(world, { type: 'Cancel', caseId: c.id, actor: lena, reason: 'duplicate' });
    for (const command of [
      { type: 'ApproveAction', caseId: c.id, actor: lena, actionId: id },
      { type: 'RejectAction', caseId: c.id, actor: lena, actionId: id, reason: 'x' },
      { type: 'ExecuteAction', caseId: c.id, actor: lena, actionId: id },
      {
        type: 'GuestReportsStillBroken',
        caseId: c.id,
        actor: guestOf(ANNA),
        reservationId: ANNA,
        text: 'still cold',
      },
      {
        type: 'RecordGuestNotified',
        caseId: c.id,
        actor: lena,
        reservationId: ANNA,
        kind: 'update',
        channel: 'app',
      },
      { type: 'RecordJobChange', caseId: c.id, actor: lena, jobId: 1, change: 'finished' },
      { type: 'LinkJob', caseId: c.id, actor: lena, jobId: 1 },
    ] as const) {
      expect(mustFail(await world.service.execute(command)).code, command.type).toBe(
        'CASE_IS_TERMINAL',
      );
    }
  });
});

describe('dedupe survives a restart (§7.3 #9)', () => {
  it('a new service on the same store finds the case of a replayed extraction', async () => {
    const world = await makeWorld();
    const input = guestCase();
    const first = must(await world.service.openFromGuestCase(input, bot));
    const restarted = new CaseService({
      store: world.store,
      data: world.service.data,
      jobPlan: world.plan,
      clock: world.clock,
      ids: new SequentialIdGenerator(),
      config: defaultConfig,
    });
    const again = must(await restarted.openFromGuestCase(input, bot));
    expect(again.case.id).toBe(first.case.id);
    expect(again.events).toEqual([]);
    expect(await world.store.streamIds()).toHaveLength(1);
  });
});

describe('staff-created tickets', () => {
  it('OpenStaffCase opens once per requestId, with floors and origin staff', async () => {
    const world = await makeWorld();
    const ticket = {
      requestId: 'req-000001',
      title: 'Smoke detector beeps',
      description: 'Reported by the cleaner',
      category: 'safety' as const,
      priority: 'low' as const,
      reservationId: ANNA,
    };
    const a = must(await world.service.openStaffCase(ticket, lena));
    expect(a.duplicate).toBe(false);
    expect(a.case.priority).toBe('urgent');
    expect(a.case.origin.kind).toBe('staff');
    expect(a.case.guestVisibility).toBe('after_notice');
    const b = must(await world.service.openStaffCase(ticket, lena));
    expect(b.duplicate).toBe(true);
    expect(b.case.id).toBe(a.case.id);
    expect(
      mustFail(await world.service.openStaffCase({ ...ticket, requestId: 'req-000002' }, bot)).code,
    ).toBe('FORBIDDEN');
  });
});

describe('job plan restore', () => {
  it('replaying the history rebuilds created and moved jobs', async () => {
    const world = await makeWorld();
    const created = must(
      await world.plan.create({
        unitId: 'unt-04d1cfc2733a',
        type: 'repair',
        name: 'Fix boiler',
        description: 'boiler',
        priority: 'high',
        dueDate: '2026-11-29',
      }),
    );
    must(
      await world.plan.reschedule(
        created.job.jobId,
        { scheduledDate: '2026-11-30', scheduledTime: '09:00' },
        'moved',
      ),
    );
    const fresh = new InMemoryJobPlan(world.service.data.jobs(), world.clock);
    for (const e of world.plan.historySnapshot()) fresh.restore(e);
    expect(await fresh.get(created.job.jobId)).toMatchObject({
      scheduledDate: '2026-11-30',
      scheduledTime: '09:00',
      type: 'repair',
    });
  });
});
