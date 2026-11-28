import {
  CaseSchema,
  LEGACY_TICKET_STATUSES,
  mapLegacyStatus,
  type RequestContext,
} from '@arbio-station/contracts-core';
import { describe, expect, it } from 'vitest';
import { CaseEventSchema } from '../src/domain/events.js';
import { upcastLegacyCase } from '../src/operations/legacy.js';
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
