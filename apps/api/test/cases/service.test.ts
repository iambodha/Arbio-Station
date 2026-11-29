import {
  CaseWorkspaceSchema,
  GuestCaseSchema,
  OperationsRowSchema,
} from '@arbio-station/contracts';
import {
  type ArbioDataSource,
  decideCase,
  OperationsError,
  replayCase,
} from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../../src/app.js';
import { CaseService } from '../../src/cases/index.js';
import { operationsOf } from '../../src/composition/operations.js';
import { createCaseReadPort } from '../../src/composition.js';
import {
  type CorrelationRepository,
  CorrelationService,
  type InterpretedProblemSignal,
} from '../../src/correlation/index.js';
import type { Database } from '../../src/db/client.js';
import {
  conversations,
  conversationTurns,
  properties,
  reservations,
  units,
} from '../../src/db/evidence-schema.js';
import { ExecutionRuntime } from '../../src/jobs/runtime.js';
import { jobs } from '../../src/jobs/schema.js';
import { approvalCard, approvalExpiry, authorize, scopesFor } from '../../src/policy/index.js';
import { VerificationService } from '../../src/verification/index.js';
import {
  action,
  context,
  createCasesTestDatabase,
  fixture,
  guest,
  NOW,
  nextEvent,
  problemOf,
  tool,
  worker,
} from './fixtures.js';

describe('operations services on PostgreSQL/PGlite', () => {
  let database: Database;
  let cases: CaseService;
  let seq = 0;
  beforeAll(async () => {
    database = await createCasesTestDatabase();
    cases = new CaseService({
      db: database.db,
      now: () => NOW,
      eventId: () => `evt_${String(++seq).padStart(8, '0')}`,
      tool: (id) => tool(id, id === 'maintenance.test_change' ? 'approval' : 'safe_auto'),
    });
  });
  afterAll(async () => {
    await database?.close();
  });
  const open = async (n: number) => {
    const s = fixture(n);
    return cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
  };

  it('uses stream versions across independent writers and atomically appends only the winner', async () => {
    const opened = await open(1);
    const second = new CaseService({ db: database.db, now: () => NOW });
    const command = {
      type: 'transition' as const,
      to: 'investigating' as const,
      reason: 'investigate',
      nextEvent,
    };
    const results = await Promise.allSettled([
      cases.execute(context(), opened.case.id, command, { ifMatch: opened.case.version }),
      second.execute(context(), opened.case.id, command, { ifMatch: opened.case.version }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({
      code: 'precondition_failed',
    });
    expect((await cases.timeline(context(), opened.case.id)).data).toHaveLength(3);
  });

  it('reads persisted snapshots after restart; filters, stable cursors, schema-valid workspace and guest projection', async () => {
    await open(2);
    await open(3);
    const fresh = new CaseService({ db: database.db });
    const page = await fresh.operationsRows(context(), {
      view: 'sla_risk',
      sort: 'priority',
      limit: 1,
    });
    expect(page.data).toHaveLength(1);
    expect(page.meta.nextCursor).not.toBeNull();
    OperationsRowSchema.parse(page.data[0]);
    const page2 = await fresh.operationsRows(context(), {
      view: 'sla_risk',
      sort: 'priority',
      limit: 1,
      cursor: page.meta.nextCursor,
    });
    expect(page2.data[0]?.caseId).not.toBe(page.data[0]?.caseId);
    await expect(
      fresh.operationsRows(context(), { sort: 'updated', cursor: page.meta.nextCursor }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    CaseWorkspaceSchema.parse(await fresh.workspace(context(), 'cas_00000002'));
    GuestCaseSchema.parse(await fresh.guestCase(guest(), 'cas_00000002'));
    await expect(fresh.workspace(guest(), 'cas_00000002')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(
      fresh.workspace({ ...context(), tenantId: 'ten_00000002' }, 'cas_00000002'),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      fresh.guestCase(
        {
          ...guest(),
          actor: { ...guest().actor, reservationId: 'rsv-000000000002' },
        } as ReturnType<typeof guest>,
        'cas_00000002',
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('cannot resolve without verifying; agent reports never confirm; the named guest can verify a problem', async () => {
    const opened = await open(4);
    await expect(
      cases.execute(
        context(),
        opened.case.id,
        { type: 'transition', to: 'resolved', reason: 'message_sent', nextEvent: null },
        { ifMatch: opened.case.version },
      ),
    ).rejects.toBeInstanceOf(OperationsError);
    const investigating = await cases.execute(
      context(),
      opened.case.id,
      { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
      { ifMatch: opened.case.version },
    );
    const report = await cases.execute(
      context(),
      opened.case.id,
      {
        type: 'report_fix',
        problemId: opened.case.primaryProblemId,
        nextEvent: { ...nextEvent, kind: 'verification' },
      },
      { ifMatch: investigating.case.version },
    );
    expect(report.case.state).toBe('verifying');
    const agent = context({
      kind: 'agent',
      agentId: 'station',
      plannerId: 'fake@1',
      runId: 'run_00000001',
    });
    await expect(
      cases.execute(
        agent,
        opened.case.id,
        {
          type: 'verify_problem',
          problemId: opened.case.primaryProblemId,
          claim: { kind: 'guest_confirmation' },
        },
        { ifMatch: report.case.version },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const resolved = await cases.execute(
      guest(),
      opened.case.id,
      {
        type: 'verify_problem',
        problemId: opened.case.primaryProblemId,
        claim: { kind: 'guest_confirmation' },
      },
      { ifMatch: report.case.version },
    );
    GuestCaseSchema.parse(resolved.case);
    expect(resolved.case).toMatchObject({ status: 'resolved' });
    expect(resolved.events).toEqual([]);
    expect(resolved.eventIds).toEqual([]);
    expect(JSON.stringify(resolved)).not.toMatch(/resolutionId|verifiedBy|fingerprint/);
    const timeline = await cases.timeline(context(), opened.case.id, null, 2);
    expect(timeline.meta.nextCursor).not.toBeNull();
    expect(
      (await cases.timeline(context(), opened.case.id, timeline.meta.nextCursor, 2)).data[0]?.id,
    ).not.toBe(timeline.data[0]?.id);
  });

  it('persists lifecycle and proofs; messages and accepted work orders never prove heating repair', async () => {
    let c = (await open(5)).case;
    const s = await cases.snapshot(worker(), c.id);
    c = (
      await cases.execute(
        worker(),
        c.id,
        {
          type: 'propose_action',
          action: {
            ...action(s),
            input: { postalCode: '10115', roomNumber: '1204', summary: '48213' },
          },
        },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        worker(),
        c.id,
        { type: 'authorize_action', actionId: 'act_00000001' },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        worker(),
        c.id,
        {
          type: 'start_action',
          actionId: 'act_00000001',
          executionId: 'tex_00000001',
          adapterId: 'test.adapter',
          adapterMode: 'simulated',
        },
        { ifMatch: c.version },
      )
    ).case;
    const receipt = {
      adapterId: 'test.adapter',
      adapterMode: 'simulated' as const,
      providerRef: '48213',
      receivedAt: NOW,
      status: 'accepted' as const,
      result: { postalCode: '10115', roomNumber: '1204' },
      evidenceId: null,
    };
    await expect(
      cases.execute(
        worker(),
        c.id,
        { type: 'confirm_action', actionId: 'act_00000001', proof: { kind: 'receipt', receipt } },
        { ifMatch: c.version },
      ),
    ).rejects.toThrow('not a completed effect');
    for (const mismatch of [{ adapterId: 'wrong.adapter' }, { adapterMode: 'live' as const }]) {
      await expect(
        cases.execute(
          worker(),
          c.id,
          {
            type: 'confirm_action',
            actionId: 'act_00000001',
            proof: { kind: 'receipt', receipt: { ...receipt, status: 'completed', ...mismatch } },
          },
          { ifMatch: c.version },
        ),
      ).rejects.toThrow('does not match execution adapter');
    }
    c = (
      await cases.execute(
        worker(),
        c.id,
        {
          type: 'confirm_action',
          actionId: 'act_00000001',
          proof: { kind: 'receipt', receipt: { ...receipt, status: 'completed' } },
        },
        { ifMatch: c.version },
      )
    ).case;
    const persisted = (await cases.snapshot(worker(), c.id)).actions[0];
    expect(persisted?.input).toEqual({ postalCode: '10115', roomNumber: '1204', summary: '48213' });
    expect(persisted?.proof).toMatchObject({
      receipt: { providerRef: '48213', result: { postalCode: '10115', roomNumber: '1204' } },
    });
    expect(await cases.verifyHistory(context(), c.id)).toBe(true);
    const heating = fixture(6, 'heating', 'heating_hot_water');
    heating.case.state = 'verifying';
    heating.actions = (await cases.snapshot(worker(), c.id)).actions.map((a) => ({
      ...a,
      caseId: heating.case.id,
      problemId: heating.case.primaryProblemId,
    }));
    expect(() =>
      new VerificationService(() => NOW).verify(worker(), heating, heating.case.primaryProblemId, {
        kind: 'repair_receipt',
        actionId: 'act_00000001',
      }),
    ).toThrow('does not prove repair');
  });

  it('preserves numeric fingerprint values in immutable snapshots', async () => {
    const s = fixture(37);
    const p = problemOf(s);
    p.fingerprint.object.label = '48213';
    p.fingerprint.location.room = '1204';
    p.fingerprint.symptom = '10115';
    await cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: p },
      { ifMatch: 0 },
    );
    expect(problemOf(await cases.snapshot(context(), s.case.id)).fingerprint).toEqual(
      p.fingerprint,
    );
    expect(await cases.verifyHistory(context(), s.case.id)).toBe(true);
  });

  it('rolls back events and snapshot if the transactional outbox fails', async () => {
    const failing = new CaseService({
      db: database.db,
      onEvents: async () => {
        throw new Error('outbox unavailable');
      },
    });
    const s = fixture(7);
    await expect(
      failing.execute(
        context(),
        s.case.id,
        { type: 'open', case: s.case, problem: problemOf(s) },
        { ifMatch: 0 },
      ),
    ).rejects.toThrow('outbox unavailable');
    await expect(cases.snapshot(context(), s.case.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses case writes for a tenant that does not exist (tenant FK, 0010)', async () => {
    const s = fixture(38);
    const tenantId = 'ten_0000000f' as typeof s.case.tenantId;
    s.case.tenantId = tenantId;
    problemOf(s).tenantId = tenantId;
    const ctx = { ...context(), tenantId };
    await expect(
      cases.execute(
        ctx,
        s.case.id,
        { type: 'open', case: s.case, problem: problemOf(s) },
        { ifMatch: 0 },
      ),
    ).rejects.toThrow();
    await expect(cases.snapshot(ctx, s.case.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('requires a matching unexpired approval and keeps consequential actions out of execution until approved', async () => {
    let c = (await open(8)).case;
    const s = await cases.snapshot(worker(), c.id);
    c = (
      await cases.execute(
        worker(),
        c.id,
        { type: 'propose_action', action: action(s, 'maintenance.test_change') },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        worker(),
        c.id,
        { type: 'authorize_action', actionId: 'act_00000001' },
        { ifMatch: c.version },
      )
    ).case;
    expect(c.state).toBe('needs_human');
    const pending = await cases.snapshot(worker(), c.id);
    expect(pending.actions[0]?.state).toBe('awaiting_approval');
    const card = pending.approvals[0];
    if (!card) throw new Error('Missing approval');
    expect(card).toMatchObject({
      policy: { policyVersion: 'operations@1' },
      impact: null,
    });
    const expired = new CaseService({ ...cases.options, now: () => '2026-11-29T10:00:00.000Z' });
    await expect(
      expired.execute(
        context(),
        c.id,
        { type: 'decide_approval', approvalId: card.approvalId, decision: 'approve', note: null },
        { ifMatch: c.version },
      ),
    ).rejects.toThrow('expired');
    c = (
      await cases.execute(
        context(),
        c.id,
        {
          type: 'decide_approval',
          approvalId: card.approvalId,
          decision: 'approve',
          note: 'Approved after review',
        },
        { ifMatch: c.version },
      )
    ).case;
    expect((await cases.snapshot(worker(), c.id)).actions[0]?.state).toBe('authorized');
    expect((await cases.snapshot(worker(), c.id)).actions[0]?.proof).toBeNull();
    expect(await cases.verifyHistory(context(), c.id)).toBe(true);
  });

  it.each(['reject', 'take_over'] as const)(
    'expires approvals durably and allows %s afterwards',
    async (decision) => {
      let c = (await open(decision === 'reject' ? 31 : 32)).case;
      const run = async (command: Parameters<CaseService['execute']>[2]) => {
        c = (await cases.execute(worker(), c.id, command, { ifMatch: c.version })).case;
      };
      await run({
        type: 'propose_action',
        action: action(await cases.snapshot(worker(), c.id), 'maintenance.test_change'),
      });
      await run({ type: 'authorize_action', actionId: 'act_00000001' });
      const card = (await cases.snapshot(worker(), c.id)).approvals[0];
      if (!card) throw new Error('Missing card');
      const expired = new CaseService({ ...cases.options, now: () => '2026-11-30T10:00:00.000Z' });
      c = (
        await expired.execute(
          worker(),
          c.id,
          { type: 'expire_approval', approvalId: card.approvalId },
          { ifMatch: c.version },
        )
      ).case;
      const snapshot = await expired.snapshot(worker(), c.id);
      expect(snapshot.actions[0]?.state).toBe('cancelled');
      expect(snapshot.approvals[0]?.status).toBe('expired');
      expect(
        (await expired.operationsRows(context())).data.find((r) => r.caseId === c.id)
          ?.pendingApprovals,
      ).toBe(0);
      await expired.execute(
        context(),
        c.id,
        { type: 'decide_approval', approvalId: card.approvalId, decision, note: null },
        { ifMatch: c.version },
      );
      expect(await expired.verifyHistory(context(), c.id)).toBe(true);
    },
  );

  it('does not let a reported fix for one problem verify another', async () => {
    let c = (await open(33)).case;
    const other = { ...problemOf(fixture(34, 'oven')), caseId: c.id };
    c = (
      await cases.execute(
        context(),
        c.id,
        {
          type: 'add_problem',
          problem: other,
          explanation: {
            reasonCode: 'distinct_problem',
            summary: 'Explicit link',
            confidence: null,
            evidenceIds: [],
            decidedBy: { kind: 'staff', id: 'sophie.wendt', displayName: null },
            decidedAt: NOW,
          },
        },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        context(),
        c.id,
        { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        worker(),
        c.id,
        { type: 'report_fix', problemId: c.primaryProblemId, nextEvent },
        { ifMatch: c.version },
      )
    ).case;
    await expect(
      cases.execute(
        guest(),
        c.id,
        { type: 'verify_problem', problemId: other.id, claim: { kind: 'guest_confirmation' } },
        { ifMatch: c.version },
      ),
    ).rejects.toThrow('no reported fix');
  });

  it('blocks update, delete and truncate of immutable history', async () => {
    for (const statement of [
      'UPDATE case_history SET hash = hash',
      'DELETE FROM case_history',
      'TRUNCATE case_history',
    ]) {
      await expect(database.exec(statement)).rejects.toThrow('case_history is append-only');
    }
    expect(await cases.verifyHistory(context(), 'cas_00000001')).toBe(true);
  });

  it('includes authorized evidence items on approval cards when supplied by the evidence adapter', async () => {
    const evidence = {
      evidenceId: 'evd_00000036',
      sourceId: 'src_00000036',
      sourceType: 'repair_job' as const,
      kind: 'repair' as const,
      title: 'Repair evidence',
      excerpt: 'Verified source excerpt',
      relevanceReason: 'Supports action',
      score: null,
      rank: 1,
      visibility: 'staff' as const,
      sourceTimestamp: NOW,
      verifiedOutcome: null,
    };
    const service = new CaseService({
      ...cases.options,
      evidence: async (_ctx, ids) => {
        expect(ids).toEqual([evidence.evidenceId]);
        return [evidence];
      },
    });
    let c = (await open(36)).case;
    const a = action(await cases.snapshot(worker(), c.id), 'maintenance.test_change');
    a.evidenceIds = [evidence.evidenceId];
    c = (
      await service.execute(
        worker(),
        c.id,
        { type: 'propose_action', action: a },
        { ifMatch: c.version },
      )
    ).case;
    await service.execute(
      worker(),
      c.id,
      { type: 'authorize_action', actionId: a.id },
      { ifMatch: c.version },
    );
    expect((await service.snapshot(worker(), c.id)).approvals[0]).toMatchObject({
      impact: null,
      evidence: [evidence],
    });
  });

  it('records every unresolved next event durably and hands off to jobs atomically once', async () => {
    await open(9);
    const keys: string[] = [];
    await expect(
      cases.dispatchWork(worker(), async () => {
        throw new Error('job insert failed');
      }),
    ).rejects.toThrow('job insert failed');
    const count = await cases.dispatchWork(worker(), async (_tx, item) => {
      keys.push(item.key);
    });
    expect(count).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      await cases.dispatchWork(worker(), async () => {
        throw new Error('must not run twice');
      }),
    ).toBe(0);
  });

  it('one verified problem cannot resolve another problem in the same case', async () => {
    let c = (await open(13)).case;
    const oven = fixture(14, 'oven');
    const p = { ...problemOf(oven), caseId: c.id };
    c = (
      await cases.execute(
        context(),
        c.id,
        {
          type: 'add_problem',
          problem: p,
          explanation: {
            reasonCode: 'staff_judgement',
            summary: 'Coordinate both appliance repairs in this case',
            confidence: null,
            evidenceIds: [],
            decidedBy: { kind: 'staff', id: 'sophie.wendt', displayName: null },
            decidedAt: NOW,
          },
        },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        context(),
        c.id,
        { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
        { ifMatch: c.version },
      )
    ).case;
    c = (
      await cases.execute(
        context(),
        c.id,
        { type: 'report_fix', problemId: c.primaryProblemId, nextEvent },
        { ifMatch: c.version },
      )
    ).case;
    const id = c.id;
    await cases.execute(
      guest(),
      c.id,
      {
        type: 'verify_problem',
        problemId: c.primaryProblemId,
        claim: { kind: 'guest_confirmation' },
      },
      { ifMatch: c.version },
    );
    c = (await cases.snapshot(context(), id)).case;
    expect(c.state).toBe('verifying');
    expect(
      (await cases.snapshot(context(), c.id)).problems.find(
        (p) => p.id === oven.case.primaryProblemId,
      )?.status,
    ).toBe('active');
    c = (
      await cases.execute(
        worker(),
        c.id,
        { type: 'report_fix', problemId: oven.case.primaryProblemId, nextEvent },
        { ifMatch: c.version },
      )
    ).case;
    await cases.execute(
      guest(),
      c.id,
      {
        type: 'verify_problem',
        problemId: oven.case.primaryProblemId,
        claim: { kind: 'guest_confirmation' },
      },
      { ifMatch: c.version },
    );
    c = (await cases.snapshot(context(), id)).case;
    expect(c.state).toBe('resolved');
  });

  it('strips prose codes before history and rejects structured credentials', async () => {
    let c = (await open(15)).case;
    c = (
      await cases.execute(
        context(),
        c.id,
        {
          type: 'add_note',
          note: {
            id: 'nte_00000001',
            caseId: c.id,
            author: { kind: 'staff', id: 'sophie.wendt', displayName: null },
            text: 'Door code 4242; email someone@example.org',
            createdAt: NOW,
          },
        },
        { ifMatch: c.version },
      )
    ).case;
    expect(JSON.stringify(await cases.timeline(context(), c.id))).not.toMatch(
      /4242|someone@example.org/,
    );
    const a = action(await cases.snapshot(worker(), c.id));
    a.input.password = 'unsearchable-secret';
    await expect(
      cases.execute(worker(), c.id, { type: 'propose_action', action: a }, { ifMatch: c.version }),
    ).rejects.toThrow('Credentials cannot enter');
    expect(JSON.stringify(await cases.guestCase(guest(), c.id))).not.toMatch(
      /Door code|sophie|email/,
    );
  });
});

describe('problem membership', () => {
  it('one problem cannot belong to two cases, including across independent writers', async () => {
    const database = await createCasesTestDatabase();
    try {
      const cases = new CaseService({ db: database.db });
      const original = fixture(16),
        other = fixture(17);
      await cases.execute(
        context(),
        original.case.id,
        { type: 'open', case: original.case, problem: problemOf(original) },
        { ifMatch: 0 },
      );
      const problem = { ...problemOf(other), id: original.case.primaryProblemId };
      await expect(
        cases.execute(
          context(),
          other.case.id,
          {
            type: 'open',
            case: { ...other.case, primaryProblemId: problem.id, problemIds: [problem.id] },
            problem,
          },
          { ifMatch: 0 },
        ),
      ).rejects.toThrow('Problem already belongs');
      await expect(cases.snapshot(context(), other.case.id)).rejects.toMatchObject({
        code: 'not_found',
      });
      const problems = await cases.problems(context(), problem.reservationId);
      expect(problems.filter((p) => p.id === problem.id)).toHaveLength(1);
      expect(
        await cases.problems({ ...context(), tenantId: 'ten_00000002' }, problem.reservationId),
      ).toEqual([]);
    } finally {
      await database.close();
    }
  });
});

describe('correlation and policy regressions', () => {
  const dishwasher = fixture(10),
    oven = fixture(11, 'oven'),
    wifi = fixture(12, 'router', 'internet');
  const repository: CorrelationRepository = {
    problems: async () => [...dishwasher.problems, ...oven.problems, ...wifi.problems],
    incidents: async () => [],
    saveIncident: async () => {},
  };
  const signal = (s = dishwasher): InterpretedProblemSignal => ({
    intent: 'report_problem',
    reservationId: problemOf(s).reservationId,
    caseId: null,
    problemId: null,
    fingerprint: problemOf(s).fingerprint,
    evidenceIds: [],
  });
  it('dishwasher and oven remain separate problems on one reservation', async () => {
    const correlation = new CorrelationService(repository, () => NOW);
    expect((await correlation.correlate(context(), signal(dishwasher))).problemId).toBe(
      dishwasher.case.primaryProblemId,
    );
    expect((await correlation.correlate(context(), signal(oven))).problemId).toBe(
      oven.case.primaryProblemId,
    );
    const other = signal(oven);
    other.fingerprint = {
      ...problemOf(oven).fingerprint,
      object: { kind: 'equipment', ref: 'washing-machine', label: 'washing machine' },
    };
    expect((await correlation.correlate(context(), other)).decision).toBe('new_problem');
  });
  it('keeps an old active object as a candidate and clarifies changed symptoms', async () => {
    const correlation = new CorrelationService(repository, () => NOW);
    const report = signal();
    if (!report.fingerprint) throw new Error('Missing fingerprint');
    report.fingerprint = { ...report.fingerprint, observedFrom: '2026-12-01T10:00:00.000Z' };
    expect((await correlation.correlate(context(), report)).problemId).toBe(
      dishwasher.case.primaryProblemId,
    );
    report.fingerprint.symptom = 'leaks';
    expect(await correlation.correlate(context(), report)).toMatchObject({
      decision: 'clarify',
      clarificationRequired: true,
    });
  });
  it('wifi is back requires a named problem; a conflicting oven target is never mutated', async () => {
    const correlation = new CorrelationService(repository, () => NOW);
    const unnamed = { ...signal(wifi), intent: 'confirm_fixed' as const };
    expect(await correlation.correlate(guest(), unnamed)).toMatchObject({
      clarificationRequired: true,
      caseId: null,
    });
    expect(
      await correlation.correlate(guest(), { ...unnamed, caseId: oven.case.id }),
    ).toMatchObject({ clarificationRequired: true, caseId: null });
    expect(
      await correlation.correlate(guest(), { ...unnamed, problemId: wifi.case.primaryProblemId }),
    ).toMatchObject({ clarificationRequired: false, problemId: wifi.case.primaryProblemId });
  });
  it('learning/input cannot weaken tiers, missing scopes forbid and service identities lack staff authority', () => {
    const s = fixture();
    expect(
      authorize(worker(), { tool: tool('payments.refund'), input: {}, case: s.case }, NOW).decision,
    ).toBe('forbidden'); // amount missing
    expect(
      authorize(worker(), { tool: tool('locks.remote_unlock'), input: {}, case: s.case }, NOW),
    ).toMatchObject({
      decision: 'needs_approval',
      tier: 'approval',
      policyVersion: 'operations@1',
    });
    expect(
      authorize({ ...worker(), scopes: [] }, { tool: tool(), input: {}, case: s.case }, NOW)
        .decision,
    ).toBe('forbidden');
    expect(scopesFor({ kind: 'service', serviceId: 'voice', keyId: 'voice-key' })).not.toContain(
      'cases:write',
    );
    // Guests hold their portal scopes plus their own conversations (W4: web chat/voice with the
    // guest bearer; the conversations service limits them to the token's reservation).
    expect(
      scopesFor(guest().actor).every(
        (s) =>
          s.startsWith('guest:') ||
          ['conversations:create', 'conversations:read', 'conversations:write'].includes(s) ||
          s === 'conversations:handoff',
      ),
    ).toBe(true);
    expect(scopesFor(guest().actor)).not.toContain('cases:read');
  });
  it('records a partial four-eyes vote and fills the missing slot with a different FinOps senior', () => {
    const s = fixture(35);
    const a = action(s, 'maintenance.test_change');
    const policy = authorize(
      worker(),
      { tool: tool(a.toolId, 'approval'), input: {}, case: s.case },
      NOW,
    );
    policy.requiredApprover = { kind: 'finops_and_senior' };
    const card = approvalCard(
      context(),
      {
        approvalId: 'apr_00000035',
        action: a,
        case: s.case,
        policy,
        impact: null,
        evidence: [],
        alternatives: [],
        cost: null,
        expiresAt: approvalExpiry(tool(), NOW),
      },
      NOW,
    );
    a.state = 'awaiting_approval';
    a.policy = policy;
    a.approvalId = card.approvalId;
    s.actions = [a];
    s.approvals = [card];
    const voter = (id: string) =>
      context({
        kind: 'staff',
        staffId: id,
        team: 'finops',
        roles: ['senior'],
        sessionId: id,
        mfaVerified: true,
      });
    let seq = 0;
    const vote = (snapshot: typeof s, id: string) =>
      decideCase(
        snapshot,
        s.case.id,
        { type: 'decide_approval', approvalId: card.approvalId, decision: 'approve', note: null },
        { request: voter(id), now: NOW, eventId: () => `evt_${String(++seq).padStart(8, '0')}` },
      );
    const first = vote(s, 'finops.one');
    expect(first.map((r) => r.event.type)).toEqual(['approval.vote_recorded']);
    const partial = first.at(-1)?.snapshot;
    if (!partial) throw new Error('Missing partial vote');
    expect(partial.approvals[0]?.status).toBe('pending');
    expect(() => vote(partial, 'finops.one')).toThrow('different person');
    const completed = vote(partial, 'finops.two');
    expect(completed.map((r) => r.event.type)).toContain('approval.decided');
    expect(completed.at(-1)?.snapshot.approvalVotes.map((v) => v.coverage)).toEqual([
      'finops',
      'senior',
    ]);
    expect(approvalExpiry({ ...tool(), capability: 'locks' }, NOW)).toBe(
      '2026-11-28T10:15:00.000Z',
    );
    expect(approvalExpiry({ ...tool(), capability: 'payments' }, NOW)).toBe(
      '2026-11-28T18:00:00.000Z',
    );
  });
  it('domain replay enforces required next events and contiguous streams', () => {
    const s = fixture();
    let n = 0;
    const records = decideCase(
      null,
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { request: context(), now: NOW, eventId: () => `evt_${String(++n).padStart(8, '0')}` },
    );
    expect(replayCase(records)?.case.version).toBe(2);
    expect(() => replayCase(records.slice(1))).toThrow('Non-contiguous');
    expect(() =>
      decideCase(
        null,
        s.case.id,
        { type: 'open', case: { ...s.case, nextEvent: null }, problem: problemOf(s) },
        { request: context(), now: NOW, eventId: () => 'evt_00000001' },
      ),
    ).toThrow('next event');
  });

  it('loads real recentTurns in createCaseReadPort and resolves active reservation + publishes SSE in ExecutionRuntime', async () => {
    const db = await createCasesTestDatabase();
    try {
      const srcLineage = (id: string) => ({
        sourceSystem: 'station' as const,
        sourceFile: 'test/cases/service.test.ts',
        sourceRecordId: id,
        sourcePath: null,
        snapshotAt: null,
        importBatchId: null,
        contentSha256: '0'.repeat(64),
      });
      await db.db.insert(properties).values([
        {
          tenantId: 'ten_00000001',
          id: 'cty-000000000001',
          layer: 'city',
          parentId: null,
          pmsId: 'pms-cty-1',
          idReference: 'BER',
          name: 'Berlin',
          cityName: 'Berlin',
          countryCode: 'DE',
          timeZone: 'Europe/Berlin',
          ordinal: 0,
          sourceLineage: srcLineage('cty-000000000001'),
        },
        {
          tenantId: 'ten_00000001',
          id: 'prp-000000000001',
          layer: 'property',
          parentId: 'cty-000000000001',
          pmsId: 'pms-prp-1',
          idReference: 'LIN-1',
          name: 'Lindenhof Berlin',
          cityName: 'Berlin',
          countryCode: 'DE',
          timeZone: 'Europe/Berlin',
          ordinal: 1,
          sourceLineage: srcLineage('prp-000000000001'),
        },
        {
          tenantId: 'ten_00000001',
          id: 'bld-000000000001',
          layer: 'building',
          parentId: 'prp-000000000001',
          pmsId: 'pms-bld-1',
          idReference: 'LIN-1-A',
          name: 'Lindenhof Building A',
          cityName: 'Berlin',
          countryCode: 'DE',
          timeZone: 'Europe/Berlin',
          ordinal: 2,
          sourceLineage: srcLineage('bld-000000000001'),
        },
      ]);
      await db.db.insert(units).values({
        tenantId: 'ten_00000001',
        id: 'unt-000000000001',
        cityId: 'cty-000000000001',
        propertyId: 'prp-000000000001',
        buildingId: 'bld-000000000001',
        pmsId: 'pms-unt-1',
        idReference: 'LIN-3B',
        name: 'Apt 3B',
        unitType: 'apartment',
        maxOccupancy: 2,
        bedrooms: 1,
        maxPetsAllowed: 0,
        timeZone: 'Europe/Berlin',
        ordinal: 1,
        sourceLineage: srcLineage('unt-000000000001'),
      });
      await db.db.insert(reservations).values({
        tenantId: 'ten_00000001',
        id: 'rsv-active0001',
        unitId: 'unt-000000000001',
        guestId: null,
        channelName: 'direct',
        lifecycleState: 'during_stay',
        paymentState: 'paid',
        arrivalDate: '2026-11-27',
        departureDate: '2026-11-30',
        checkInTime: '15:00',
        checkOutTime: '11:00',
        checkInAt: new Date('2026-11-27T14:00:00.000Z'),
        checkOutAt: new Date('2026-11-30T10:00:00.000Z'),
        timeZone: 'Europe/Berlin',
        adults: 2,
        children: 0,
        infants: 0,
        pets: 0,
        ordinal: 1,
        sourceLineage: srcLineage('rsv-active0001'),
      });
      await db.db.insert(conversations).values({
        tenantId: 'ten_00000001',
        id: 'cnv_turnport0001',
        externalId: 'ext-conv-1',
        channel: 'whatsapp',
        status: 'active',
        reservationId: 'rsv-active0001',
        unitId: 'unt-000000000001',
        startedAt: new Date(NOW),
        lastTurnAt: new Date(NOW),
        ordinal: 1,
        sourceLineage: srcLineage('cnv_turnport0001'),
      });
      await db.db.insert(conversationTurns).values({
        tenantId: 'ten_00000001',
        id: 'trn_turnport0001',
        revision: 1,
        conversationId: 'cnv_turnport0001',
        ordinal: 1,
        speaker: 'guest',
        speakerName: 'Guest',
        textOriginal: 'The smart lock is beeping loudly.',
        observedAt: new Date(NOW),
        acceptedAt: new Date(NOW),
        sourceLineage: srcLineage('trn_turnport0001'),
      });

      const pack = {
        reservation: (id: string) => ({ resourceId: id, unitResourceId: 'unt-000000000001' }),
        unit: (id: string) => ({ resourceId: id }),
        smartLock: () => ({ batteryLevel: 12 }),
        unitIdsForLock: () => ['unt-000000000001'],
        buildingIdOf: () => 'bld-000000000001',
        propertyIdOf: () => 'prp-000000000001',
        resolveUnit: () => ({ region: { propertyManagementTeam: 'property_management_de' } }),
        smartLocks: () => [{ resourceId: 'slk-000000000001', batteryLevel: 12 }],
        units: () => [],
      } as unknown as ArbioDataSource;
      const deps = {
        db: db.db,
        env: { nodeEnv: 'test', demoMode: false },
        pack,
        clock: { now: () => new Date(NOW) },
        operations: { systemTenantId: 'ten_00000001', runRecovery: { intervalMs: 0 } },
      } as unknown as AppDeps;
      const ops = operationsOf(deps);
      const runtime = new ExecutionRuntime(deps);

      const notices: unknown[] = [];
      const unsubscribe = ops.events.subscribeNotices('ten_00000001', (frame) => {
        notices.push(frame);
      });
      try {
        await runtime.detect('ten_00000001');
        const [queued] = await db.db.select().from(jobs);
        if (!queued) throw new Error('Expected detector intake job');
        await runtime.processIntake(queued);
      } finally {
        unsubscribe();
      }

      expect(notices.length).toBeGreaterThan(0);
      const rows = await ops.cases.operationsRows(context());
      expect(rows.data).toHaveLength(1);
      const openedCaseId = rows.data[0]?.caseId;
      if (!openedCaseId) throw new Error('Expected opened case');
      const snap = await ops.cases.snapshot(worker(), openedCaseId);
      expect(snap.case.scope.reservationIds).toEqual(['rsv-active0001']);

      const readPort = createCaseReadPort(db.db, ops.cases);
      const loaded = await readPort.loadCase(context(), { caseId: openedCaseId });
      expect(loaded?.recentTurns.map((t) => t.text.original)).toEqual([
        'The smart lock is beeping loudly.',
      ]);
    } finally {
      await db.close();
    }
  });
});
