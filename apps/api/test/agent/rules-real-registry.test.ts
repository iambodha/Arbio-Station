import { describe, expect, it } from 'vitest';
import {
  createBudgetTracker,
  createCentralPlanner,
  createContextAssembler,
  DEFAULT_BUDGET,
} from '../../src/agent/index.js';
import { toolInputValidator } from '../../src/tools/index.js';
import { scenario, staffCtx, worldOf } from './fixtures.js';
import { noLlm } from './plans.js';

const s09 = scenario('S09');

/** rules@1 with the REAL tool-registry validator (no LLM key) on a snapshot, optionally stay-less. */
const run = async (text: string, stripStay = false) => {
  const w = worldOf([s09]);
  const base = await createContextAssembler(w).assembleContext(staffCtx(), {
    subject: { caseId: s09.caseId },
    role: 'agent',
    purpose: 'plan',
  });
  const snap = stripStay ? { ...base, stay: null } : base;
  const planner = createCentralPlanner({ gateway: noLlm(), validator: toolInputValidator });
  return planner.plan(
    snap,
    {
      kind: 'turn_accepted',
      ref: 'trn_test0001',
      turn: { turnId: 'trn_test0001', text, language: 'en' },
    },
    createBudgetTracker(DEFAULT_BUDGET),
  );
};

describe('rules@1 against the real tool registry', () => {
  it('heating fault -> work order survives the guard with the registered input shape', async () => {
    const r = await run('The heating in my apartment is not working');
    expect(r.plannerId).toBe('rules@1');
    expect(r.report.dropped).toEqual([]);
    const wo = r.plan.proposedActions.find((a) => a.toolId === 'maintenance.create_work_order');
    expect(wo?.input).toMatchObject({
      reservationId: s09.reservation.id,
      unitId: s09.unit.id,
    });
    expect(String(wo?.input.description)).toMatch(/heating/i);
  });

  it('no unit/reservation -> explicit needs_human handoff, not a silent drop', async () => {
    const r = await run('The heating in my apartment is not working', true);
    expect(r.plan.proposedActions).toEqual([]);
    expect(r.plan.humanReason).toBe('low_confidence');
    expect(r.plan.humanReasonDetail).toMatch(/person must/);
  });

  it('freezing raises priority', async () => {
    const r = await run("The heating is not working and it's freezing");
    expect(['high', 'urgent']).toContain(r.plan.problemUpdate?.priority);
  });
});
