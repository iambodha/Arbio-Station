import {
  CaseSchema,
  LEGACY_TICKET_STATUSES,
  mapLegacyStatus,
  type RequestContext,
} from '@arbio-station/contracts-core';
import { describe, expect, it } from 'vitest';
import { CaseEventSchema } from '../src/domain/events.js';
import { upcastLegacyCase } from '../src/operations/legacy.js';
import { decideCase } from '../src/operations/model.js';
import { executionProof } from './execution-proof.js';
import { bot, makeWorld, openAnna, run, sophie, system } from './fixtures.js';

const ctx: RequestContext = {
  tenantId: 'ten_00000001',
  actor: { kind: 'system', component: 'migration' },
  scopes: [],
  correlationId: 'cor_00000001',
};

describe('legacy replay upcasting', () => {
  it.each(LEGACY_TICKET_STATUSES)(
    'maps %s without rewriting the historical stream',
    async (status) => {
      const world = await makeWorld();
      const c = await openAnna(world);
      const history = await world.service.history(c.id);
      const event = CaseEventSchema.parse({
        ...history.at(-1),
        seq: history.length + 1,
        eventId: `${c.id}:${history.length + 1}`,
        type: 'StatusChanged',
        payload: { from: c.status, to: status, reason: 'historical status' },
      });
      const s = upcastLegacyCase([...history, event], ctx);
      expect(s?.case.state).toBe(mapLegacyStatus(status).state);
      expect(s?.case.primaryProblemId).not.toBe(s?.case.id);
      if (s) CaseSchema.parse(s.case);
      if (status === 'closed') expect(s?.resolutions[0]?.method).toBe('human_override');
      else if (s && !['cancelled', 'merged'].includes(status))
        expect(s.case.nextEvent?.dueAt).toBeTruthy();
    },
  );

  it('system ActionExecuted without a receipt migrates to unknown; fresh staff execution carries proof', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'share_self_help_tip',
      reason: 'A curated tip',
    });
    const actionId = proposed.case.actions[0]?.id ?? '';
    const history = await world.service.history(c.id);
    const bare = CaseEventSchema.parse({
      ...history.at(-1),
      seq: history.length + 1,
      eventId: `${c.id}:${history.length + 1}`,
      source: 'system',
      actorId: null,
      type: 'ActionExecuted',
      payload: { actionId, result: null },
    });
    const migrated = upcastLegacyCase([...history, bare], ctx);
    expect(migrated?.actions[0]).toMatchObject({ state: 'unknown', proof: null });
    const denied = await run(world, {
      type: 'ExecuteAction',
      caseId: c.id,
      actor: system,
      actionId,
    });
    expect(denied.events).toHaveLength(1);
    expect(denied.events[0]).toMatchObject({
      type: 'PolicyEvaluated',
      payload: { allowed: false, rule: 'execution_proof_required' },
    });
    const confirmed = await run(world, {
      type: 'ExecuteAction',
      caseId: c.id,
      actor: sophie,
      actionId,
      proof: executionProof(sophie),
    });
    expect(confirmed.events.map((e) => e.type)).toEqual([
      'PolicyEvaluated',
      'ActionAuthorized',
      'ActionExecutionStarted',
      'ActionExecutionConfirmed',
    ]);
    expect(confirmed.events.some((e) => e.type === 'ActionExecuted')).toBe(false);
    expect(upcastLegacyCase(await world.service.history(c.id), ctx)?.actions[0]?.proof).toEqual(
      executionProof(sophie),
    );
  });
});

describe('scheduler case commands', () => {
  it('audits reminder assignment and provider ETA without escalating the case', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const snapshot = upcastLegacyCase(await world.service.history(c.id), ctx);
    if (!snapshot) throw new Error('missing case');
    const now = '2026-11-28T10:00:00.000Z';
    let seq = 0;
    const decision = { request: ctx, now, eventId: () => `evt_${String(++seq).padStart(8, '0')}` };
    const assigned = decideCase(
      snapshot,
      snapshot.case.id,
      { type: 'assign_followup', staffId: 'sophie.wendt' },
      decision,
    );
    const next = assigned.at(-1)?.snapshot;
    if (!next) throw new Error('missing assignment');
    expect(assigned[0]?.event.type).toBe('case.assigned');
    expect(next.case.owner.assigneeStaffId).toBe('sophie.wendt');
    expect(next.case.state).toBe(snapshot.case.state);
    expect(next.case.escalation).toEqual(snapshot.case.escalation);
    const eta = {
      kind: 'provider_callback' as const,
      dueAt: '2026-11-28T16:00:00.000Z',
      description: 'Expected provider arrival',
      followupId: null,
    };
    const updated = decideCase(
      next,
      next.case.id,
      { type: 'set_next_event', nextEvent: eta },
      decision,
    );
    expect(updated.at(-1)?.snapshot.case.nextEvent).toEqual(eta);
    expect(updated[0]?.event.type).toBe('case.updated');
    const external: RequestContext = {
      ...ctx,
      actor: { kind: 'external', name: 'vendor', keyId: null, partyKind: 'vendor' },
    };
    expect(() =>
      decideCase(
        next,
        next.case.id,
        { type: 'assign_followup', staffId: 'sophie.wendt' },
        { ...decision, request: external },
      ),
    ).toThrow('Only the scheduler');
  });
});
