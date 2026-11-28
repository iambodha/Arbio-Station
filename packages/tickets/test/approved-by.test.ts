import { describe, expect, it } from 'vitest';
import type { CaseEvent } from '../src/domain/events.js';
import { executionProof } from './execution-proof.js';
import {
  bot,
  lena,
  makeWorld,
  nadia,
  openAnna,
  run,
  seniorManager,
  sophie,
  system,
} from './fixtures.js';

const stamps = (events: readonly CaseEvent[]) =>
  events.map((e) => [e.type, e.source, e.approvedBy] as const);

describe('approvedBy: an agent or the system acting on a human approval names that human', () => {
  it('worker confirms a one_tap action Sophie approved: the execution and its consequences carry her staffId', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 200,
      params: { visitAt: '2026-11-28T15:00:00.000Z' },
      reason: 'Kowalczyk at 16:00',
    });
    const actionId = proposed.case.actions[0]?.id ?? '';
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: sophie, actionId });
    const executed = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(system),
      caseId: c.id,
      actor: system,
      actionId,
    });
    expect(stamps(executed.events)).toEqual([
      ['PolicyEvaluated', 'system', 'sophie.wendt'],
      ['ActionAuthorized', 'system', 'sophie.wendt'],
      ['ActionExecutionStarted', 'system', 'sophie.wendt'],
      ['ActionExecutionConfirmed', 'system', 'sophie.wendt'],
      ['ExpectedResolutionChanged', 'system', 'sophie.wendt'],
      ['StatusChanged', 'system', 'sophie.wendt'],
    ]);
  });

  it('a person executing it themselves, or a worker confirming a safe_auto action, has no approvedBy', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const tech = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 200,
      reason: 'x',
    });
    const techId = tech.case.actions[0]?.id ?? '';
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: sophie, actionId: techId });
    const byStaff = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(sophie),
      caseId: c.id,
      actor: sophie,
      actionId: techId,
    });
    expect(byStaff.events.every((e) => e.approvedBy === null)).toBe(true);
    const tip = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'share_self_help_tip',
      reason: 'heater',
    });
    const auto = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(system),
      caseId: c.id,
      actor: system,
      actionId: tip.case.actions.at(-1)?.id ?? '',
    });
    expect(auto.events.every((e) => e.approvedBy === null)).toBe(true);
  });

  it('a two-person approval names the person who completed it', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const big = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'offer_compensation',
      amountEur: 900,
      reason: 'Whole stay without heating',
    });
    const actionId = big.case.actions[0]?.id ?? '';
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: nadia, actionId });
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: seniorManager, actionId });
    const executed = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(system),
      caseId: c.id,
      actor: system,
      actionId,
    });
    expect(executed.events.find((e) => e.type === 'ActionExecutionConfirmed')?.approvedBy).toBe(
      'senior.manager',
    );
  });

  it('system follow-ups in other commands (create_job → job linked and recorded) carry it too', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const job = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'create_job',
      params: { jobType: 'repair', name: 'Boiler check' },
      reason: 'Boiler F.28',
    });
    const actionId = job.case.actions[0]?.id ?? '';
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: lena, actionId });
    await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(system),
      caseId: c.id,
      actor: system,
      actionId,
    });
    const history = await world.service.history(c.id);
    const followUps = history.filter(
      (e) => e.type === 'JobLinked' || e.type === 'JobChangeRecorded',
    );
    expect(followUps.length).toBeGreaterThanOrEqual(2);
    expect(followUps.every((e) => e.source === 'system' && e.approvedBy === 'lena.hartmann')).toBe(
      true,
    );
  });
});
