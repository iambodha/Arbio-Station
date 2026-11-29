import { actorRefOf } from '@arbio-station/contracts';
import type { ArbioDataSource } from '@arbio-station/tickets';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppDeps } from '../src/app.js';
import { caseSnapshots, caseWorkOutbox } from '../src/cases/schema.js';
import { CaseService } from '../src/cases/service.js';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { enqueue, JobQueue } from '../src/jobs/queue.js';
import { pruneExecution } from '../src/jobs/retention.js';
import { ExecutionRuntime } from '../src/jobs/runtime.js';
import { adapterEffects, intakeEvents, jobs } from '../src/jobs/schema.js';
import { toolOf } from '../src/tools/registry.js';
import {
  context,
  fixture,
  NOW,
  nextEvent,
  problemOf,
  seedTenants,
  worker,
} from './cases/fixtures.js';

const data = {
  reservation: (id: string) => ({ resourceId: id, unitResourceId: 'unt-000000000001' }),
  unit: (id: string) => ({ resourceId: id }),
  smartLock: () => ({ batteryLevel: 10 }),
  unitIdsForLock: () => ['unt-000000000001'],
  buildingIdOf: () => 'bld-000000000001',
  propertyIdOf: () => 'prp-000000000001',
  resolveUnit: () => ({ region: { propertyManagementTeam: 'property_management_de' } }),
  smartLocks: () => [{ resourceId: 'slk-000000000001', batteryLevel: 10 }],
  units: () => [],
} as unknown as ArbioDataSource;

describe('W3b review regressions', () => {
  let database: Database;
  let runtime: ExecutionRuntime;
  let time = NOW;
  beforeAll(async () => {
    database = await createTestDatabase();
    await seedTenants(database, [
      'ten_00000001',
      'ten_atomic001',
      'ten_poison001',
      'ten_retention001',
    ]);
    runtime = new ExecutionRuntime({
      db: database.db,
      env: { demoMode: false },
      pack: data,
      clock: { now: () => new Date(time) },
    } as AppDeps);
    vi.spyOn(runtime.cases.options, 'policyFacts').mockResolvedValue({
      regionTeam: 'property_management_de',
      ownerConsentGranted: true,
    });
  });
  afterAll(async () => database?.close());
  async function job(
    kind: string,
    key: string,
    payload: Record<string, unknown>,
    tenant = context().tenantId,
  ) {
    const id = await enqueue(database.db, tenant, kind, key, payload, time);
    const [row] = await database.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.tenantId, tenant), eq(jobs.id, id)));
    if (!row) throw new Error('missing job');
    return row;
  }
  async function open(n: number) {
    const s = fixture(n);
    await runtime.cases.execute(
      worker(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
    const current = await runtime.cases.snapshot(worker(), s.case.id);
    await runtime.cases.execute(
      worker(),
      s.case.id,
      { type: 'transition', to: 'investigating', reason: 'review', nextEvent },
      { ifMatch: current.case.version },
    );
    return s.case.id;
  }
  async function action(n: number, toolId = 'maintenance.create_work_order') {
    const caseId = await open(n);
    const a = await runtime.tools.propose(
      worker(),
      {
        caseId,
        toolId,
        input: toolId.startsWith('comms.')
          ? { reservationId: 'rsv-000000000001', channel: 'sms', text: 'Hello' }
          : {
              reservationId: 'rsv-000000000001',
              unitId: 'unt-000000000001',
              description: 'Repair heating',
              ...(toolId.startsWith('vendor.') ? { amountEur: 50 } : {}),
            },
        rationale: 'Arrange help',
      },
      `review-${n}`,
    );
    if (a.state === 'awaiting_approval') {
      if (!a.approvalId) throw new Error('missing approval');
      const s = await runtime.cases.snapshot(worker(), caseId);
      await runtime.cases.execute(
        context({ ...context().actor, roles: ['admin'] }),
        caseId,
        { type: 'decide_approval', approvalId: a.approvalId, decision: 'approve', note: null },
        { ifMatch: s.case.version },
      );
    }
    const j = await job('execute_action', `run-${n}`, { caseId, actionId: a.id });
    await runtime.runner.run(j);
    return a;
  }
  async function callback(a: { id: string; idempotencyKey: string }, outcome: string, suffix = '') {
    const [effect] = await database.db
      .select()
      .from(adapterEffects)
      .where(
        and(
          eq(adapterEffects.tenantId, context().tenantId),
          eq(adapterEffects.key, a.idempotencyKey),
        ),
      );
    if (!effect) throw new Error('missing effect');
    const ack = await runtime.intake.accept(context(), 'simulator', 'provider_callback', {
      callbackId: `${a.id}:${outcome}:${suffix}`,
      adapterId: effect.receipt.adapterId,
      providerRef: effect.receipt.providerRef,
      status: outcome === 'declined' ? 'failed' : 'completed',
      occurredAt: time,
      payload: { outcome, etaAt: '2026-11-28T16:00:00.000Z' },
    });
    const j = await job('intake_correlate', `apply:${ack.intakeId}`, { intakeId: ack.intakeId });
    await runtime.processIntake(j);
    await runtime.processIntake(j); // crash after commit / before queue finish
    return effect;
  }
  it('keeps accepted vendor bookings pending without failed reconciliation, then records acceptance and ETA', async () => {
    const a = await action(1201, 'vendor.book_technician');
    let s = await runtime.cases.snapshot(worker(), a.caseId);
    expect(s.actions[0]?.state).toBe('provider_pending');
    expect((await runtime.tools.detail(worker(), a.id)).executions[0]?.status).toBe(
      'provider_pending',
    );
    expect(s.case.nextEvent?.kind).toBe('provider_callback');
    expect(
      await database.db
        .select()
        .from(caseWorkOutbox)
        .where(
          and(eq(caseWorkOutbox.caseId, a.caseId), eq(caseWorkOutbox.kind, 'reconcile_action')),
        ),
    ).toHaveLength(0);
    // Even an explicit reconciliation of an accepted receipt completes without a retry loop.
    await runtime.runner.run(
      await job('reconcile_action', 'pending-reconcile', { caseId: a.caseId, actionId: a.id }),
    );
    await callback(a, 'accepted');
    s = await runtime.cases.snapshot(worker(), a.caseId);
    expect(s.actions[0]?.state).toBe('confirmed');
    expect(s.case.nextEvent?.dueAt).toBe('2026-11-28T16:00:00.000Z');
    expect(s.notes.filter((n) => n.text.includes('Vendor accepted'))).toHaveLength(1);
    await callback(a, 'declined', 'late');
    const declined = await runtime.cases.snapshot(worker(), a.caseId);
    expect(declined.case.nextEvent?.kind).toBe('human_action');
    expect(declined.case.nextEvent?.dueAt).toBe(time);
  });
  it('records vendor decline on confirmed work orders, escalates and preserves the creation receipt', async () => {
    const a = await action(1202);
    const effect = await callback(a, 'declined');
    const s = await runtime.cases.snapshot(worker(), a.caseId);
    expect(s.case.state).toBe('needs_human');
    expect(s.case.escalation?.reason).toBe('provider_outage');
    expect(s.notes.some((n) => n.text.includes('Vendor declined'))).toBe(true);
    const adapter = runtime.adapters(context().tenantId).get('maintenance');
    expect((await adapter.reconcile(effect.receipt.providerRef))?.status).toBe('completed');
    const get = toolOf('maintenance.get_work_order');
    if (!get) throw new Error('missing work order tool');
    expect(
      (
        await adapter.invoke(
          get,
          { providerRef: effect.receipt.providerRef, reservationId: 'rsv-000000000001' },
          'get-declined',
        )
      ).status,
    ).toBe('completed');
  });
  it('writes communication delivery to the case timeline once', async () => {
    const a = await action(1203, 'comms.send_guest_message');
    await callback(a, 'delivered');
    const s = await runtime.cases.snapshot(worker(), a.caseId);
    expect(s.notes.filter((n) => n.text.includes('Communication delivery delivered'))).toHaveLength(
      1,
    );
    expect(s.case.nextEvent?.kind).not.toBe('provider_callback');
  });
  it('dead-letters expired poison jobs after four claims with an error code', async () => {
    const poison = await job('poison', 'poison-cap', {}, 'ten_poison001');
    await database.db
      .update(jobs)
      .set({ status: 'running', attempts: 4, leaseUntil: time, leaseToken: 'old' })
      .where(eq(jobs.id, poison.id));
    await new JobQueue(database.db, () => time).claim();
    const [saved] = await database.db.select().from(jobs).where(eq(jobs.id, poison.id));
    expect(saved?.status).toBe('failed');
    expect(saved?.lastError).toBe('attempts_exhausted');
    expect(saved?.attempts).toBe(4);
    expect(saved?.leaseToken).toBeNull();
  });
  it('skips an intake unique-index race and propagates unrelated database failures', async () => {
    const db = {
      transaction: vi
        .fn()
        .mockRejectedValueOnce({ cause: { code: '23505', constraint: 'jobs_intake_running_idx' } })
        .mockRejectedValueOnce(new Error('offline')),
    };
    const queue = new JobQueue(db as unknown as AppDeps['db'], () => time);
    expect(await queue.claim()).toBeNull();
    await expect(queue.claim()).rejects.toThrow('offline');
  });
  it('rolls back case opening and correlation together after a crash and safely retries committed work', async () => {
    const tenantId = 'ten_atomic001';
    const ack = await runtime.intake.accept({ tenantId }, 'devices', 'device', {
      eventId: 'atomic-device',
      deviceId: 'slk-000000000001',
      kind: 'battery_low',
      observedAt: time,
      unitId: 'unt-000000000001',
    });
    const j = await job('intake_correlate', 'atomic-job', { intakeId: ack.intakeId }, tenantId);
    const execute = CaseService.prototype.execute;
    const spy = vi.spyOn(CaseService.prototype, 'execute').mockImplementation(async function (
      this: CaseService,
      ...args
    ) {
      const result = await execute.apply(this, args);
      if (args[2].type === 'open') throw new Error('crash-after-open');
      return result;
    });
    try {
      await expect(runtime.processIntake(j)).rejects.toThrow('crash-after-open');
    } finally {
      spy.mockRestore();
    }
    expect(
      await database.db.select().from(caseSnapshots).where(eq(caseSnapshots.tenantId, tenantId)),
    ).toHaveLength(0);
    await runtime.processIntake(j);
    await runtime.processIntake(j);
    expect(
      await database.db.select().from(caseSnapshots).where(eq(caseSnapshots.tenantId, tenantId)),
    ).toHaveLength(1);
  });
  it('uses indexed action identity and hides actions belonging to another team', async () => {
    const a = await action(1204);
    const foreign = context({ ...context().actor, team: 'guest_comm_de_at', roles: ['member'] });
    await expect(runtime.tools.find(foreign, a.id)).rejects.toMatchObject({ code: 'not_found' });
    expect((await runtime.cases.findAction(worker(), a.idempotencyKey, true)).action.id).toBe(a.id);
    const indexes = await database.db.execute<{ indexname: string }>(
      sql`SELECT indexname FROM pg_indexes WHERE indexname IN ('case_actions_provider_idx', 'adapter_provider_idx', 'jobs_case_idx', 'execution_intake_id_idx', 'intake_signatures_expiry_idx')`,
    );
    expect(Array.isArray(indexes) ? indexes : (indexes as { rows: unknown[] }).rows).toHaveLength(
      5,
    );
  });
  it('uses provider and case lookup indexes under PostgreSQL query planning', async () => {
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const result = await tx.execute(
        sql`EXPLAIN SELECT * FROM adapter_effects WHERE tenant_id = 'ten_00000001' AND receipt->>'adapterId' = 'maintenance.simulator' AND receipt->>'providerRef' = 'maintenance_test'`,
      );
      expect(JSON.stringify(result)).toContain('adapter_provider_idx');
      const actions = await tx.execute(
        sql`EXPLAIN SELECT * FROM case_actions WHERE tenant_id = 'ten_00000001' AND provider_key = 'test'`,
      );
      expect(JSON.stringify(actions)).toContain('case_actions_provider_idx');
      const followups = await tx.execute(
        sql`EXPLAIN SELECT * FROM jobs WHERE tenant_id = 'ten_00000001' AND kind = 'followup_due' AND payload->>'caseId' = 'cas_00001205'`,
      );
      expect(JSON.stringify(followups)).toContain('jobs_case_idx');
    });
  });
  it('assigns a staff reminder and records it once without escalation or recurring reminders', async () => {
    const caseId = await open(1205);
    const reminder = await job('followup_due', 'staff-reminder', {
      caseId,
      followup: {
        id: 'fup_00000001',
        description: 'Call the guest',
        createdBy: actorRefOf(context().actor),
      },
    });
    await runtime.runner.run(reminder);
    await runtime.runner.run(reminder);
    const s = await runtime.cases.snapshot(worker(), caseId);
    expect(s.case.state).toBe('investigating');
    expect(s.case.escalation).toBeNull();
    expect(s.case.owner.assigneeStaffId).toBe(context().actor.staffId);
    expect(s.notes.filter((n) => n.text.includes('Follow-up due'))).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(jobs)
        .where(eq(jobs.idempotencyKey, `reminder:${reminder.id}`)),
    ).toHaveLength(0);
  });
  it('deduplicates unchanged detector conditions across minutes and retains dedupe after pruning intake', async () => {
    const tenant = 'ten_retention001';
    await runtime.detect(tenant);
    time = '2026-11-28T10:02:00.000Z';
    await runtime.detect(tenant);
    const [row] = await database.db
      .select()
      .from(intakeEvents)
      .where(eq(intakeEvents.tenantId, tenant));
    expect(
      await database.db.select().from(intakeEvents).where(eq(intakeEvents.tenantId, tenant)),
    ).toHaveLength(1);
    if (!row) throw new Error('missing detector event');
    await database.db
      .update(jobs)
      .set({ status: 'completed', payload: { intakeId: row.id, finishedAt: time } })
      .where(and(eq(jobs.tenantId, tenant), eq(jobs.kind, 'intake_correlate')));
    time = '2026-12-29T10:02:00.000Z';
    // Keep observing the same condition, so its tombstone remains active through retention.
    await runtime.intake.accept(
      { tenantId: tenant },
      'detector',
      row.kind,
      { ...row.payload, observedAt: time },
      true,
    );
    await pruneExecution(database.db, time);
    expect(
      await database.db.select().from(intakeEvents).where(eq(intakeEvents.tenantId, tenant)),
    ).toHaveLength(0);
    expect(await database.db.select().from(jobs).where(eq(jobs.tenantId, tenant))).toHaveLength(0);
    await runtime.detect(tenant);
    expect(
      await database.db.select().from(intakeEvents).where(eq(intakeEvents.tenantId, tenant)),
    ).toHaveLength(0);
  });
});
