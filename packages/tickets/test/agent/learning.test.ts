import { describe, expect, it } from 'vitest';
import {
  applyPolicy,
  computeAutonomyStats,
  decideLearning,
  defaultOwnerFor,
  detectRuleSuggestions,
  evolveLearning,
  initialLearningState,
  type LearningContext,
  replayLearning,
} from '../../src/agent/learning.js';
import { LearningService } from '../../src/agent/learning-service.js';
import { suggestCompensation } from '../../src/compensation/suggest.js';
import { defaultConfig } from '../../src/config/index.js';
import type { Decision } from '../../src/domain/agent.js';
import type { Actor } from '../../src/domain/common.js';
import type { ActionType } from '../../src/domain/enums.js';
import type { LearningCommand, LearningEvent, LearningState } from '../../src/domain/learning.js';
import { InMemoryLearningStore } from '../../src/service/event-store.js';
import { SequentialIdGenerator } from '../../src/shared/ids.js';
import { SimulatedClock } from '../../src/shared/time.js';
import { bot, lena, pmLeadBerlin, priya, system } from '../fixtures.js';

const lead: Actor = { ...pmLeadBerlin, sessionId: 'ses-lead', mfaVerified: true } as Actor;
const ctx = (): LearningContext => ({
  clock: new SimulatedClock('2026-11-28T12:00:00.000Z'),
  ids: new SequentialIdGenerator(),
  config: defaultConfig,
});

let n = 0;
const decision = (patch: Partial<Decision> = {}): Decision => {
  n += 1;
  return {
    id: `dec-${n.toString(16).padStart(12, '0')}`,
    cardId: `card:${n}`,
    ticketId: 'cas-000000000001',
    subject: { kind: 'action', actionId: `act-${n}` },
    outcome: 'confirm',
    optionId: null,
    edits: [],
    reason: null,
    actionType: 'approve_late_checkout',
    correction: null,
    decidedBy: 'lena.hartmann',
    decidedAt: `2026-11-28T10:${String(n % 60).padStart(2, '0')}:00.000Z`,
    ...patch,
  };
};

const shareEdit = (): Partial<Decision> => ({
  outcome: 'edit',
  actionType: 'offer_compensation',
  correction: 'compensation_share:severe',
  edits: [
    { path: 'amountEur', from: 236, to: 118 },
    { path: 'share', from: 1, to: 0.5 },
  ],
});

/** Runs commands in order, like a store would: returns the final state and all events. */
const runAll = (commands: readonly LearningCommand[], c = ctx(), from = initialLearningState()) => {
  let state: LearningState = from;
  const events: LearningEvent[] = [];
  for (const command of commands) {
    const r = decideLearning(command, state, c);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    for (const e of r.value) {
      events.push(e);
      state = evolveLearning(state, e);
    }
  }
  return { state, events };
};
const observe = (d: Decision): LearningCommand => ({
  type: 'ObserveDecision',
  actor: system,
  decision: d,
});
const types = (events: readonly LearningEvent[]) => events.map((e) => e.type);

describe('autonomy stats', () => {
  it('counts per action type; alternatives count as edits; duplicates once; rate over decisions', () => {
    const a = decision({ actionType: 'relocate_guest' });
    const stats = computeAutonomyStats([
      a,
      a,
      decision({ actionType: 'relocate_guest', outcome: 'edit', correction: 'toUnitId' }),
      decision({
        actionType: 'relocate_guest',
        outcome: 'choose_alternative',
        correction: 'alternative:x',
      }),
      decision({ actionType: 'relocate_guest', outcome: 'reject', correction: 'rejected' }),
      decision({ actionType: 'book_hotel' }),
      decision({ actionType: null }),
    ]);
    expect(stats).toEqual([
      {
        actionType: 'book_hotel',
        proposals: 1,
        acceptedUnchanged: 1,
        edited: 0,
        rejected: 0,
        acceptanceRate: 1,
        lastDecisionAt: expect.any(String),
      },
      {
        actionType: 'relocate_guest',
        proposals: 4,
        acceptedUnchanged: 1,
        edited: 2,
        rejected: 1,
        acceptanceRate: 0.25,
        lastDecisionAt: expect.any(String),
      },
    ]);
    expect(computeAutonomyStats([])).toEqual([]);
  });
});

describe('rule suggestions', () => {
  it('not before the threshold, exactly at it, never twice for the same pattern', () => {
    const input = {
      existing: [],
      config: defaultConfig,
      now: new Date('2026-11-28T12:00:00Z'),
      ids: new SequentialIdGenerator(),
    };
    const two = [decision(shareEdit()), decision(shareEdit())];
    expect(detectRuleSuggestions({ ...input, decisions: two })).toEqual([]);
    const three = [...two, decision(shareEdit())];
    const [s] = detectRuleSuggestions({ ...input, decisions: three });
    expect(s).toMatchObject({
      pattern: {
        actionType: 'offer_compensation',
        correction: 'compensation_share:severe',
        value: '0.5',
      },
      occurrences: 3,
      evidence: three.map((d) => d.id),
      proposedChange: { kind: 'compensation_share', severity: 'severe', share: 0.5 },
      status: 'pending',
    });
    expect(detectRuleSuggestions({ ...input, decisions: three, existing: s ? [s] : [] })).toEqual(
      [],
    );
  });

  it('owner and priority corrections map to config changes; other corrections do not', () => {
    const input = {
      existing: [],
      config: defaultConfig,
      now: new Date('2026-11-28T12:00:00Z'),
      ids: new SequentialIdGenerator(),
    };
    const owner = (): Partial<Decision> => ({
      outcome: 'edit',
      actionType: null,
      correction: 'owner:internet',
      edits: [
        {
          path: 'steps.0.subticket.owningTeam',
          from: 'guest_comm_de_at',
          to: 'property_management_de',
        },
      ],
    });
    const prio = (to: string): Partial<Decision> => ({
      outcome: 'edit',
      actionType: null,
      correction: 'priority:internet',
      edits: [{ path: 'steps.0.assessment.priority', from: 'medium', to }],
    });
    const time = (): Partial<Decision> => ({
      outcome: 'edit',
      correction: 'newCheckOutTime',
      edits: [{ path: 'params.newCheckOutTime', from: '13:00', to: '12:00' }],
    });
    const out = detectRuleSuggestions({
      ...input,
      decisions: [
        owner(),
        owner(),
        owner(),
        prio('high'),
        prio('high'),
        prio('high'),
        prio('low'),
        prio('low'),
        prio('low'),
        time(),
        time(),
        time(),
      ].map(decision),
    });
    expect(out.map((x) => x.proposedChange)).toEqual([
      { kind: 'default_owner', category: 'internet', team: 'property_management_de' },
      { kind: 'priority_floor', category: 'internet', minimum: 'high' },
    ]);
  });
});

describe('decideLearning: the policy stream', () => {
  it('ObserveDecision → DecisionObserved; at the threshold RuleSuggested; idempotent; bots cannot feed it', () => {
    const d = [decision(shareEdit()), decision(shareEdit()), decision(shareEdit())];
    const first = runAll([observe(d[0] as Decision), observe(d[1] as Decision)]);
    expect(types(first.events)).toEqual(['DecisionObserved', 'DecisionObserved']);
    const third = runAll([observe(d[2] as Decision)], ctx(), first.state);
    expect(types(third.events)).toEqual(['DecisionObserved', 'RuleSuggested']);
    expect(third.events[0]).toMatchObject({
      eventId: 'policy:3',
      streamId: 'policy',
      seq: 3,
      source: 'system',
    });
    expect(runAll([observe(d[2] as Decision)], ctx(), third.state).events).toEqual([]);
    const byBot = runAll([{ type: 'ObserveDecision', actor: bot, decision: decision() }]);
    expect(byBot.events[0]).toMatchObject({
      type: 'LearningPolicyEvaluated',
      payload: { command: 'ObserveDecision', allowed: false, rule: 'only_system_or_staff_observe' },
    });
    expect(byBot.state.decisions).toEqual([]);
  });

  it('AutonomySuggested: not before autonomyMinDecisions, exactly at the acceptance threshold', () => {
    const min = defaultConfig.learning.autonomyMinDecisions; // 20
    const confirms = (k: number, actionType: ActionType = 'approve_late_checkout') =>
      Array.from({ length: k }, () => observe(decision({ actionType })));
    const before = runAll(confirms(min - 1));
    expect(before.state.autonomySuggestions).toEqual([]);
    const at = runAll(confirms(1), ctx(), before.state);
    expect(types(at.events)).toEqual(['DecisionObserved', 'AutonomySuggested']);
    expect(at.state.autonomySuggestions[0]).toMatchObject({
      actionType: 'approve_late_checkout',
      currentTier: 'one_tap',
      acceptanceRate: 1,
      decisions: min,
      threshold: 0.9,
      status: 'pending',
    });
    // Exactly 90 % over 20 decisions is enough; 85 % is not.
    const reject = (actionType: ActionType) =>
      observe(decision({ actionType, outcome: 'reject', correction: 'rejected' }));
    const ninety = runAll([
      ...confirms(18, 'extend_stay'),
      reject('extend_stay'),
      reject('extend_stay'),
    ]);
    expect(ninety.state.autonomySuggestions.map((a) => [a.actionType, a.acceptanceRate])).toEqual([
      ['extend_stay', 0.9],
    ]);
    const eightyFive = runAll([
      ...confirms(17, 'extend_stay'),
      reject('extend_stay'),
      reject('extend_stay'),
      reject('extend_stay'),
    ]);
    expect(eightyFive.state.autonomySuggestions).toEqual([]);
    // Pending: no second suggestion. Never for security types or types already safe_auto.
    expect(runAll(confirms(1), ctx(), at.state).state.autonomySuggestions).toHaveLength(1);
    expect(runAll(confirms(min, 'remote_unlock')).state.autonomySuggestions).toEqual([]);
    expect(runAll(confirms(min, 'send_guest_message')).state.autonomySuggestions).toEqual([]);
  });

  it('only a lead approves or rejects rules; approval publishes a versioned config change', () => {
    const observed = runAll([
      observe(decision(shareEdit())),
      observe(decision(shareEdit())),
      observe(decision(shareEdit())),
    ]);
    const suggestionId = observed.state.suggestions[0]?.id ?? '';
    for (const actor of [lena, priya, bot]) {
      const denied = runAll(
        [{ type: 'ApproveRuleSuggestion', actor, suggestionId }],
        ctx(),
        observed.state,
      );
      expect(denied.events).toHaveLength(1);
      expect(denied.events[0]).toMatchObject({
        type: 'LearningPolicyEvaluated',
        payload: { command: 'ApproveRuleSuggestion', allowed: false, rule: 'lead_only' },
      });
      expect(denied.state.suggestions[0]?.status).toBe('pending');
    }
    const approved = runAll(
      [
        {
          type: 'ApproveRuleSuggestion',
          actor: lead,
          suggestionId,
          reason: 'Half the nightly rate is our practice',
        },
      ],
      ctx(),
      observed.state,
    );
    expect(types(approved.events)).toEqual([
      'LearningPolicyEvaluated',
      'RuleSuggestionDecided',
      'PolicyVersionPublished',
    ]);
    expect(approved.events[2]).toMatchObject({
      source: 'staff',
      actorId: 'jonas.albrecht',
      sessionId: 'ses-lead',
      mfaVerified: true,
      approvedBy: 'jonas.albrecht',
      payload: {
        policy: {
          version: 1,
          approvedBy: 'jonas.albrecht',
          changes: [{ kind: 'compensation_share', severity: 'severe', share: 0.5 }],
          origin: { kind: 'rule_suggestion', ref: suggestionId },
        },
      },
    });
    expect(approved.state.suggestions[0]).toMatchObject({
      status: 'approved',
      decidedBy: 'jonas.albrecht',
    });
    // Decided once: approving again is an impossible command.
    const again = decideLearning(
      { type: 'ApproveRuleSuggestion', actor: lead, suggestionId },
      approved.state,
      ctx(),
    );
    expect(again.ok ? 'ok' : again.error.code).toBe('INVALID_DECISION');
    const unknown = decideLearning(
      { type: 'RejectRuleSuggestion', actor: lead, suggestionId: 'sug-x', reason: 'no' },
      approved.state,
      ctx(),
    );
    expect(unknown.ok ? 'ok' : unknown.error.code).toBe('UNKNOWN_SUGGESTION');
    const rejected = runAll(
      [{ type: 'RejectRuleSuggestion', actor: lead, suggestionId, reason: 'Too generous' }],
      ctx(),
      observed.state,
    );
    expect(types(rejected.events)).toEqual(['LearningPolicyEvaluated', 'RuleSuggestionDecided']);
    expect(rejected.state.policyVersions).toEqual([]);
  });

  it('promotion to safe_auto: lead only, audited, a new policy version; never for security or human_only', () => {
    const min = defaultConfig.learning.autonomyMinDecisions;
    const observed = runAll(Array.from({ length: min }, () => observe(decision())));
    const byMember = runAll(
      [
        {
          type: 'PromoteActionType',
          actor: lena,
          actionType: 'approve_late_checkout',
          reason: 'x',
        },
      ],
      ctx(),
      observed.state,
    );
    expect(byMember.events[0]?.payload).toMatchObject({ allowed: false, rule: 'lead_only' });
    const promoted = runAll(
      [
        {
          type: 'PromoteActionType',
          actor: lead,
          actionType: 'approve_late_checkout',
          reason: '20 of 20 accepted unchanged',
        },
      ],
      ctx(),
      observed.state,
    );
    expect(types(promoted.events)).toEqual([
      'LearningPolicyEvaluated',
      'ActionTypePromoted',
      'PolicyVersionPublished',
    ]);
    expect(promoted.events[1]).toMatchObject({
      approvedBy: 'jonas.albrecht',
      payload: {
        actionType: 'approve_late_checkout',
        fromTier: 'one_tap',
        toTier: 'safe_auto',
        version: 1,
      },
    });
    expect(promoted.state.promoted).toEqual(['approve_late_checkout']);
    expect(promoted.state.autonomySuggestions[0]?.status).toBe('promoted');
    expect(
      promoted.events[2]?.type === 'PolicyVersionPublished' &&
        promoted.events[2].payload.policy.origin,
    ).toEqual({
      kind: 'autonomy_promotion',
      ref: observed.state.autonomySuggestions[0]?.id,
    });
    const twice = decideLearning(
      { type: 'PromoteActionType', actor: lead, actionType: 'approve_late_checkout', reason: 'x' },
      promoted.state,
      ctx(),
    );
    expect(twice.ok ? 'ok' : twice.error.code).toBe('INVALID_DECISION');
    for (const actionType of ['release_backup_code', 'refund'] as const) {
      const never = runAll([{ type: 'PromoteActionType', actor: lead, actionType, reason: 'x' }]);
      expect(never.events[0]?.payload).toMatchObject({ allowed: false, rule: 'never_auto' });
      expect(never.state.policyVersions).toEqual([]);
    }
  });

  it('dismissing an autonomy suggestion: lead only; a new one needs another full window', () => {
    const min = defaultConfig.learning.autonomyMinDecisions;
    const observed = runAll(Array.from({ length: min }, () => observe(decision())));
    const id = observed.state.autonomySuggestions[0]?.id ?? '';
    const dismissed = runAll(
      [
        {
          type: 'DismissAutonomySuggestion',
          actor: lead,
          suggestionId: id,
          reason: 'Not on weekends yet',
        },
      ],
      ctx(),
      observed.state,
    );
    expect(dismissed.state.autonomySuggestions[0]?.status).toBe('dismissed');
    const more = runAll(
      Array.from({ length: min - 1 }, () => observe(decision())),
      ctx(),
      dismissed.state,
    );
    expect(more.state.autonomySuggestions).toHaveLength(1);
    const full = runAll([observe(decision())], ctx(), more.state);
    expect(full.state.autonomySuggestions).toHaveLength(2);
  });

  it('is deterministic and replayable', () => {
    const commands = [
      observe(decision(shareEdit())),
      observe(decision(shareEdit())),
      observe(decision(shareEdit())),
    ];
    const a = runAll(commands);
    const b = runAll(commands);
    expect(a.events).toEqual(b.events);
    expect(replayLearning(a.events)).toEqual(a.state);
    expect(a.state.version).toBe(a.events.length);
  });
});

describe('versioned config', () => {
  it('applyPolicy applies approved changes in version order without touching the base', () => {
    const v = (version: number, changes: Parameters<typeof applyPolicy>[1][number]['changes']) => ({
      version,
      createdAt: '2026-11-28T12:00:00.000Z',
      approvedBy: 'jonas.albrecht',
      changes,
      reason: 'r',
      origin: { kind: 'rule_suggestion' as const, ref: `sug-${version}` },
    });
    const versions = [
      v(2, [{ kind: 'compensation_share', severity: 'severe', share: 0.75 }]),
      v(1, [
        { kind: 'compensation_share', severity: 'severe', share: 0.5 },
        { kind: 'action_tier', actionType: 'approve_late_checkout', tier: 'safe_auto' },
      ]),
      v(3, [
        { kind: 'priority_floor', category: 'internet', minimum: 'medium' },
        { kind: 'priority_floor', category: 'access', minimum: 'medium' },
        { kind: 'default_owner', category: 'internet', team: 'property_management_de' },
      ]),
    ];
    const config = applyPolicy(defaultConfig, versions);
    expect(config.compensationShare.severe).toBe(0.75);
    expect(config.actions.approve_late_checkout.tier).toBe('safe_auto');
    expect(config.priorityFloors).toContainEqual({
      category: 'internet',
      minimum: 'medium',
      onlyWhenVulnerableGuests: false,
    });
    // A learned floor never lowers an existing one (access stays high).
    expect(config.priorityFloors).toContainEqual({
      category: 'access',
      minimum: 'high',
      onlyWhenVulnerableGuests: false,
    });
    expect(defaultConfig.compensationShare.severe).toBe(1);
    expect(defaultConfig.actions.approve_late_checkout.tier).toBe('one_tap');
    expect(defaultOwnerFor('internet', versions)).toBe('property_management_de');
    expect(defaultOwnerFor('water', versions)).toBeNull();
    expect(applyPolicy(defaultConfig, [])).toBe(defaultConfig);
  });
});

describe('LearningService over InMemoryLearningStore', () => {
  it('persists the policy stream; the config in force changes after a lead approves', async () => {
    const store = new InMemoryLearningStore();
    const svc = new LearningService({
      store,
      clock: new SimulatedClock('2026-11-28T12:00:00.000Z'),
      ids: new SequentialIdGenerator(),
      config: defaultConfig,
    });
    for (let i = 0; i < 3; i++) {
      const r = await svc.execute({
        type: 'ObserveDecision',
        actor: system,
        decision: decision(shareEdit()),
      });
      expect(r.ok).toBe(true);
    }
    const state = await svc.state();
    const suggestionId = state.suggestions[0]?.id ?? '';
    const denied = await svc.execute({ type: 'ApproveRuleSuggestion', actor: priya, suggestionId });
    expect(denied.ok && denied.value.events[0]?.type).toBe('LearningPolicyEvaluated');
    const approved = await svc.execute({
      type: 'ApproveRuleSuggestion',
      actor: lead,
      suggestionId,
    });
    expect(approved.ok).toBe(true);
    const events = await store.load('policy');
    expect(events.map((e) => e.eventId)).toEqual(events.map((_, i) => `policy:${i + 1}`));
    expect(replayLearning(events)).toEqual(await svc.state());
    const before = suggestCompensation(
      { impact: { nightsAffected: 2, severity: 'severe' } },
      { pricing: { accommodation: 0, nightlyRate: 118, currency: 'EUR' } },
      defaultConfig,
    );
    const after = suggestCompensation(
      { impact: { nightsAffected: 2, severity: 'severe' } },
      { pricing: { accommodation: 0, nightlyRate: 118, currency: 'EUR' } },
      await svc.policy(),
    );
    expect([before?.amountEur, after?.amountEur]).toEqual([236, 118]);
    const invalid = await svc.execute({
      type: 'PromoteActionType',
      actor: lead,
      actionType: 'approve_late_checkout',
      reason: '',
    });
    expect(invalid.ok ? 'ok' : invalid.error.code).toBe('VALIDATION_FAILED');
  });
});
