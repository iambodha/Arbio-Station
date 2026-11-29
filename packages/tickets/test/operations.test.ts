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

  it('supports claim, release, handover lifecycle, set_agent_mode, modified approvals and take_over assignment', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const snapshot = upcastLegacyCase(await world.service.history(c.id), ctx);
    if (!snapshot) throw new Error('missing case');
    snapshot.case.owner = { team: 'guest_comm_de_at', assigneeStaffId: null };
    const now = '2026-11-28T10:00:00.000Z';
    let seq = 0;
    const mkDecision = (actor: RequestContext['actor']) => ({
      request: { ...ctx, actor },
      now,
      eventId: () => `evt_${String(++seq).padStart(8, '0')}`,
    });
    const lena: RequestContext['actor'] = {
      kind: 'staff',
      staffId: 'lena.hartmann',
      team: 'guest_comm_de_at',
      roles: ['member'],
      sessionId: 'sess-lena',
      mfaVerified: true,
    };
    const jonas: RequestContext['actor'] = {
      kind: 'staff',
      staffId: 'jonas.albrecht',
      team: 'property_management_de',
      roles: ['lead'],
      sessionId: 'sess-jonas',
      mfaVerified: true,
    };

    const snapOf = (events: ReturnType<typeof decideCase>) => {
      const s = events.at(-1)?.snapshot;
      if (!s) throw new Error('missing snapshot');
      return s;
    };

    let cur = snapOf(decideCase(snapshot, snapshot.case.id, { type: 'claim' }, mkDecision(lena)));
    expect(cur.case.owner.assigneeStaffId).toBe('lena.hartmann');

    cur = snapOf(
      decideCase(cur, cur.case.id, { type: 'release', reason: 'Shift ending' }, mkDecision(lena)),
    );
    expect(cur.case.owner.assigneeStaffId).toBeNull();

    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        {
          type: 'request_handover',
          toTeam: 'property_management_de',
          toStaffId: null,
          reason: 'PM repair',
        },
        mkDecision(lena),
      ),
    );
    expect(cur.case.pendingHandover?.toTeam).toBe('property_management_de');

    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        { type: 'decline_handover', reason: 'Need photos first' },
        mkDecision(jonas),
      ),
    );
    expect(cur.case.pendingHandover).toBeNull();
    expect(cur.case.owner.team).toBe('guest_comm_de_at');

    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        {
          type: 'request_handover',
          toTeam: 'property_management_de',
          toStaffId: 'jonas.albrecht',
          reason: 'Photos attached',
        },
        mkDecision(lena),
      ),
    );
    cur = snapOf(decideCase(cur, cur.case.id, { type: 'accept_handover' }, mkDecision(jonas)));
    expect(cur.case.owner).toEqual({
      team: 'property_management_de',
      assigneeStaffId: 'jonas.albrecht',
    });
    expect(cur.case.pendingHandover).toBeNull();

    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        { type: 'set_agent_mode', mode: 'paused', reason: 'Manual handling' },
        mkDecision(jonas),
      ),
    );
    expect(cur.case.agentMode).toBe('paused');

    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        { type: 'set_agent_mode', mode: 'autonomous', reason: 'Resume' },
        mkDecision(jonas),
      ),
    );
    expect(cur.case.agentMode).toBe('autonomous');

    const actionItem = {
      id: 'act_00000099',
      tenantId: cur.case.tenantId,
      caseId: cur.case.id,
      problemId: cur.case.primaryProblemId,
      toolId: 'comms.send_guest_message',
      toolVersion: 1,
      input: { reservationId: cur.case.scope.reservationIds[0] ?? 'rsv-1', text: 'Original' },
      inputPreview: 'Original',
      state: 'proposed' as const,
      automationTier: 'approval' as const,
      policy: null,
      approvalId: null,
      proposedBy: { kind: 'staff' as const, id: 'jonas.albrecht', displayName: null },
      runId: null,
      rationale: 'Update guest',
      evidenceIds: [],
      idempotencyKey: 'action:99',
      attempts: 0,
      lastExecutionId: null,
      proof: null,
      failure: null,
      createdAt: now,
      updatedAt: now,
    };
    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        { type: 'propose_action', action: actionItem },
        mkDecision(jonas),
      ),
    );
    const policy = {
      decision: 'needs_approval' as const,
      tier: 'approval' as const,
      ruleId: 'comms.send_guest_message:approval',
      policyVersion: 'operations@1',
      reason: 'Requires review',
      requiredApprover: { kind: 'team_lead' as const, team: 'property_management_de' },
      evaluatedAt: now,
    };
    const card = {
      approvalId: 'apr_00000099',
      status: 'pending' as const,
      caseId: cur.case.id,
      caseTitle: cur.case.title,
      priority: cur.case.priority,
      action: {
        actionId: actionItem.id,
        toolId: actionItem.toolId,
        label: actionItem.toolId,
        preview: actionItem.inputPreview,
        input: actionItem.input,
        automationTier: 'approval' as const,
      },
      recommendation: { text: 'Review', confidence: null, runId: null },
      impact: null,
      cost: null,
      policy,
      evidence: [],
      alternatives: [],
      consequenceIfIgnored: null,
      requiredApprover: policy.requiredApprover,
      expiresAt: '2026-11-29T10:00:00.000Z',
      createdAt: now,
    };
    cur = snapOf(
      decideCase(
        cur,
        cur.case.id,
        { type: 'authorize_action', actionId: actionItem.id, policy, approval: card },
        mkDecision(jonas),
      ),
    );
    expect(cur.case.state).toBe('needs_human');

    const afterMod = snapOf(
      decideCase(
        cur,
        cur.case.id,
        {
          type: 'decide_approval',
          approvalId: card.approvalId,
          decision: 'approve',
          note: 'Polite wording',
          modifiedInput: { ...actionItem.input, text: 'Polite update' },
          policy,
        },
        mkDecision(jonas),
      ),
    );
    expect(afterMod.approvals[0]?.status).toBe('modified');
    expect(afterMod.actions[0]?.input).toMatchObject({ text: 'Polite update' });
    expect(afterMod.actions[0]?.state).toBe('authorized');
    expect(afterMod.case.state).toBe('investigating');

    const sophieStaff: RequestContext['actor'] = {
      kind: 'staff',
      staffId: 'sophie.wendt',
      team: 'property_management_de',
      roles: ['lead'],
      sessionId: 'sess-sophie',
      mfaVerified: true,
    };
    const taken = snapOf(
      decideCase(
        cur,
        cur.case.id,
        {
          type: 'decide_approval',
          approvalId: card.approvalId,
          decision: 'take_over',
          note: 'Handling directly',
        },
        mkDecision(sophieStaff),
      ),
    );
    expect(taken.case.agentMode).toBe('paused');
    expect(taken.case.owner.assigneeStaffId).toBe('sophie.wendt');
    expect(taken.case.state).toBe('investigating');
  });
});
