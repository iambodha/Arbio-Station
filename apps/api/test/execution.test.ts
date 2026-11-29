import {
  ExecutionProofSchema,
  operationById,
  TOOL_CATALOGUE,
  ToolReceiptSchema,
} from '@arbio-station/contracts';
import type { ArbioDataSource } from '@arbio-station/tickets';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../src/app.js';
import { caseHistory, caseSnapshots, caseWorkOutbox } from '../src/cases/schema.js';
import { CaseService } from '../src/cases/service.js';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { setRawBody } from '../src/http/body.js';
import { serviceVerifier, signIntake } from '../src/intake/hmac.js';
import { IntakeService } from '../src/intake/service.js';
import { AdapterRegistry, Simulator, simulators } from '../src/integrations/registry.js';
import { enqueue, JobQueue } from '../src/jobs/queue.js';
import { JobRunner } from '../src/jobs/runner.js';
import { ExecutionRuntime } from '../src/jobs/runtime.js';
import { adapterEffects, intakeEvents, jobs } from '../src/jobs/schema.js';
import { descriptorOf, toolOf, toolRegistry } from '../src/tools/registry.js';
import { ToolService } from '../src/tools/service.js';
import { context, fixture, NOW, nextEvent, problemOf, seedTenants } from './cases/fixtures.js';

const data = {
  reservation: (id: string) =>
    id === 'rsv-000000000001' ? { resourceId: id, unitResourceId: 'unt-000000000001' } : undefined,
  reservationTimes: () => ({
    checkInAt: new Date('2026-11-28T10:00:00Z'),
    checkOutAt: new Date('2026-11-29T10:00:00Z'),
  }),
  unit: (id: string) => ({ resourceId: id }),
  reservationsOverlapping: () => [],
  smartLock: () => ({ batteryLevel: 55 }),
  unitIdsForLock: () => ['unt-000000000001'],
  buildingIdOf: () => 'bld-000000000001',
  propertyIdOf: () => 'prp-000000000001',
  resolveUnit: () => ({
    region: { propertyManagementTeam: 'property_management_de' },
    smartLockIds: ['slk-000000000001'],
  }),
} as unknown as ArbioDataSource;

describe('durable execution', () => {
  let database: Database;
  let time = NOW;
  const now = () => time;
  let cases: CaseService;
  let tools: ToolService;
  let runner: JobRunner;
  beforeAll(async () => {
    database = await createTestDatabase();
    await seedTenants(database, [
      'ten_00000001',
      'ten_00000002',
      'ten_caps0001',
      'ten_detect001',
      'ten_device001',
      'ten_lease0001',
      'ten_pms00001',
      'ten_vendor001',
    ]);
    cases = new CaseService({ db: database.db, now, tool: toolOf });
    tools = new ToolService(cases, now);
    runner = new JobRunner(
      database.db,
      cases,
      {
        adapters: (tenant) => simulators(database.db, tenant, data, now),
        intake: async () => {},
        callback: async () => {},
        detectors: async () => {},
      },
      now,
    );
  });
  afterAll(async () => {
    await database?.close();
  });
  const open = async (n: number) => {
    const s = fixture(n);
    await cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
    const current = await cases.snapshot(context(), s.case.id);
    await cases.execute(
      context(),
      s.case.id,
      { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
      { ifMatch: current.case.version },
    );
    return s.case.id;
  };
  const propose = async (n: number, toolId = 'comms.send_guest_message') => {
    const caseId = await open(n);
    return tools.propose(
      context(),
      {
        caseId,
        toolId,
        input: {
          reservationId: 'rsv-000000000001',
          channel: 'sms',
          text: 'We are reviewing your request.',
        },
        rationale: 'Acknowledge request',
      },
      `proposal-${n}`,
    );
  };
  it('defines every catalogue entry and exports valid descriptors', () => {
    for (const entry of TOOL_CATALOGUE) expect(toolRegistry.has(entry.toolId)).toBe(true);
    for (const tool of toolRegistry.values()) expect(descriptorOf(tool).id).toBe(tool.id);
  });
  it('queues auto actions without inline effects and confirms only after a validated receipt', async () => {
    const action = await propose(901);
    expect(action.state).toBe('authorized');
    expect(await database.db.select().from(adapterEffects)).toHaveLength(0);
    await runner.once();
    const saved = (await tools.find(context(), action.id)).action;
    expect(saved.state).toBe('confirmed');
    expect(saved.proof?.kind).toBe('receipt');
    const history = await database.db
      .select()
      .from(caseHistory)
      .where(eq(caseHistory.caseId, action.caseId));
    expect(history.filter((r) => r.record.event.type === 'guest.notified')).toHaveLength(1);
    expect((await tools.detail(context(), action.id)).executions[0]?.status).toBe('confirmed');
    expect(await database.db.select().from(adapterEffects)).toHaveLength(1);
    await runner.dispatch();
    const [job] = await database.db.select().from(jobs).where(eq(jobs.kind, 'execute_action'));
    expect(job).toBeDefined();
    if (!job) throw new Error('Missing execution job');
    await runner.run(job);
    expect(await database.db.select().from(adapterEffects)).toHaveLength(1);
    expect(
      ExecutionProofSchema.safeParse({ kind: 'receipt', receipt: { status: 'rejected' } }).success,
    ).toBe(false);
  });
  it('replays one SMS, work order and refund across new adapter instances', async () => {
    for (const [capability, toolId, input] of [
      [
        'comms',
        'comms.send_guest_message',
        { reservationId: 'rsv-000000000001', channel: 'sms', text: 'Hello' },
      ],
      [
        'maintenance',
        'maintenance.create_work_order',
        {
          reservationId: 'rsv-000000000001',
          unitId: 'unt-000000000001',
          description: 'Repair heating',
        },
      ],
      [
        'payments',
        'payments.refund',
        { reservationId: 'rsv-000000000001', amountEur: 25, reason: 'Approved refund' },
      ],
    ] as const) {
      const tool = toolOf(toolId);
      if (!tool) throw new Error('Missing tool');
      const a = new Simulator(database.db, 'ten_00000002', capability, data, now);
      const receipt = await a.invoke(tool, input, `replay:${toolId}`);
      expect(ToolReceiptSchema.parse(receipt).status).toBe('completed');
      expect(
        await new Simulator(database.db, 'ten_00000002', capability, data, now).invoke(
          tool,
          input,
          `replay:${toolId}`,
        ),
      ).toEqual(receipt);
    }
    expect(
      await database.db
        .select()
        .from(adapterEffects)
        .where(eq(adapterEffects.tenantId, 'ten_00000002')),
    ).toHaveLength(3);
  });
  it('resolves a unit-scoped lock status read to the unit smart lock', async () => {
    const tool = toolOf('locks.get_lock_status');
    if (!tool) throw new Error('Missing lock status tool');
    const receipt = await new Simulator(database.db, 'ten_00000002', 'locks', data, now).invoke(
      tool,
      { unitId: 'unt-000000000001' },
      'lock-unit-read',
    );
    expect(receipt.status).toBe('completed');
    expect(receipt.result).toMatchObject({ batteryLevel: 55 });
  });
  it('reclaims an expired lease and fences completion from its previous owner', async () => {
    await enqueue(database.db, 'ten_lease0001', 'test', 'lease', {}, now());
    const queue = new JobQueue(database.db, now, 1000);
    let first = await queue.claim();
    while (first && first.kind !== 'test') {
      await queue.finish(first);
      first = await queue.claim();
    }
    expect(first).not.toBeNull();
    if (!first) throw new Error('Missing first lease');
    time = new Date(Date.parse(time) + 2000).toISOString();
    const second = await queue.claim();
    if (!second) throw new Error('Missing reclaimed lease');
    expect(second.id).toBe(first.id);
    expect(second?.attempts).toBe(2);
    await queue.finish(first);
    const [row] = await database.db.select().from(jobs).where(eq(jobs.id, first.id));
    expect(row?.status).toBe('running');
    await queue.finish(second);
  });
  it('does not enqueue policy-forbidden lock writes from staff proposal scope', async () => {
    const caseId = await open(902);
    const action = await tools.propose(
      context(),
      {
        caseId,
        toolId: 'locks.remote_unlock',
        input: { reservationId: 'rsv-000000000001', lockId: 'slk-000000000001' },
        rationale: 'Try unlock',
      },
      'denied',
    );
    expect(action.state).toBe('rejected');
    const outbox = await database.db
      .select()
      .from(caseWorkOutbox)
      .where(and(eq(caseWorkOutbox.caseId, caseId), eq(caseWorkOutbox.kind, 'execute_action')));
    expect(outbox).toHaveLength(0);
  });
  it('recovers a non-idempotent executing action by reconciliation without invoking again', async () => {
    const a = await propose(903);
    await runner.dispatch();
    const rows = await database.db.select().from(jobs).where(eq(jobs.kind, 'execute_action'));
    const job = rows.find((j) => j.payload.actionId === a.id);
    if (!job) throw new Error('Missing execution job');
    const ctx = { ...context({ kind: 'system', component: 'job_runner' }) };
    const s = await cases.snapshot(ctx, a.caseId);
    await cases.execute(
      ctx,
      a.caseId,
      {
        type: 'start_action',
        actionId: a.id,
        executionId: 'tex_crash0001',
        adapterId: 'comms.simulator',
        adapterMode: 'simulated',
      },
      { ifMatch: s.case.version },
    );
    let invokes = 0;
    const adapter = new Simulator(database.db, ctx.tenantId, 'comms', data, now);
    const registry = simulators(database.db, ctx.tenantId, data, now);
    registry.adapters.set('comms', {
      status: () => adapter.status(),
      invoke: async () => {
        invokes++;
        throw new Error('must_not_invoke');
      },
      reconcile: async () => null,
    });
    const crashed = new JobRunner(
      database.db,
      cases,
      {
        adapters: () => registry,
        intake: async () => {},
        callback: async () => {},
        detectors: async () => {},
      },
      now,
    );
    await expect(crashed.run(job)).rejects.toThrow('reconciliation_pending');
    expect(invokes).toBe(0);
    expect((await tools.find(context(), a.id)).action.state).toBe('unknown');
  });
  it('turns uncertain non-idempotent invocation into unknown, never confirmed', async () => {
    const a = await propose(904);
    await runner.dispatch();
    const job = (await database.db.select().from(jobs).where(eq(jobs.kind, 'execute_action'))).find(
      (j) => j.payload.actionId === a.id,
    );
    if (!job) throw new Error('Missing execution job');
    const adapter = new Simulator(database.db, context().tenantId, 'comms', data, now);
    const registry = simulators(database.db, context().tenantId, data, now);
    registry.adapters.set('comms', {
      status: () => adapter.status(),
      invoke: async () => {
        throw new Error('timeout');
      },
      reconcile: async () => null,
    });
    const timeoutRunner = new JobRunner(
      database.db,
      cases,
      {
        adapters: () => registry,
        intake: async () => {},
        callback: async () => {},
        detectors: async () => {},
      },
      now,
    );
    await timeoutRunner.run(job);
    expect((await tools.find(context(), a.id)).action.state).toBe('unknown');
  });
  it('bounds safe retries with one stable provider key and audits every attempt', async () => {
    const caseId = await open(905);
    const a = await tools.propose(
      context(),
      {
        caseId,
        toolId: 'cleaning.create_work_order',
        input: {
          reservationId: 'rsv-000000000001',
          unitId: 'unt-000000000001',
          description: 'Prepare unit',
        },
        rationale: 'Arrange cleaning',
      },
      'retry-cleaning',
    );
    expect(a.state).toBe('authorized');
    await runner.dispatch();
    const job = (await database.db.select().from(jobs).where(eq(jobs.kind, 'execute_action'))).find(
      (j) => j.payload.actionId === a.id,
    );
    if (!job) throw new Error('Missing execution job');
    const adapter = new Simulator(database.db, context().tenantId, 'cleaning', data, now);
    const registry = simulators(database.db, context().tenantId, data, now);
    const keys: string[] = [];
    registry.adapters.set('cleaning', {
      status: () => adapter.status(),
      invoke: async (_tool, _input, key) => {
        keys.push(key);
        throw new Error('provider_503');
      },
      reconcile: async () => null,
    });
    const retrying = new JobRunner(
      database.db,
      cases,
      {
        adapters: () => registry,
        intake: async () => {},
        callback: async () => {},
        detectors: async () => {},
      },
      now,
    );
    for (let attempts = 1; attempts <= 4; attempts++) {
      if (attempts < 4)
        await expect(retrying.run({ ...job, attempts })).rejects.toThrow('safe_retry');
      else await retrying.run({ ...job, attempts });
    }
    expect(new Set(keys).size).toBe(1);
    expect((await tools.find(context(), a.id)).action.state).toBe('failed');
    expect((await tools.detail(context(), a.id)).executions).toHaveLength(4);
    await runner.run({
      ...job,
      id: 'job_retry0001',
      attempts: 1,
      payload: { ...job.payload, retryAuthorized: true },
    });
    const confirmed = (await tools.find(context(), a.id)).action;
    expect(confirmed.state).toBe('confirmed');
    expect(confirmed.failure).toBeNull();
  });
  it('labels every dev adapter simulated and rejects live simulator fallback', () => {
    const registry = simulators(database.db, context().tenantId, data, now);
    expect(
      registry.statuses().every((s) => s.mode === 'simulated' && s.label === 'simulated'),
    ).toBe(true);
    expect(() => new AdapterRegistry('live', [...registry.adapters.values()])).toThrow(
      'adapter_mode_mismatch',
    );
  });
  it('rejects PMS conflicts and enforces aggregate refund caps', async () => {
    const occupiedData = {
      ...data,
      reservationsOverlapping: () => [
        { resourceId: 'rsv-000000000002', unitResourceId: 'unt-000000000002' },
      ],
    } as unknown as ArbioDataSource;
    const pms = new Simulator(database.db, 'ten_caps0001', 'pms', occupiedData, now);
    const move = toolOf('pms.relocate_guest');
    const refund = toolOf('payments.refund');
    if (!move || !refund) throw new Error('Missing tools');
    const receipt = await pms.invoke(
      move,
      {
        reservationId: 'rsv-000000000001',
        unitId: 'unt-000000000002',
        from: '2026-11-28T10:00:00.000Z',
        to: '2026-11-29T10:00:00.000Z',
      },
      'move-conflict',
    );
    expect(receipt.status).toBe('rejected');
    const payments = new Simulator(database.db, 'ten_caps0001', 'payments', data, now);
    expect(
      (
        await payments.invoke(
          refund,
          { reservationId: 'rsv-000000000001', amountEur: 300, reason: 'Approved refund' },
          'refund1',
        )
      ).status,
    ).toBe('completed');
    expect(
      (
        await payments.invoke(
          refund,
          { reservationId: 'rsv-000000000001', amountEur: 300, reason: 'Second refund' },
          'refund2',
        )
      ).status,
    ).toBe('rejected');
  });
  it('reads the latest simulated PMS move across adapter restarts at the same clock time', async () => {
    const move = toolOf('pms.relocate_guest');
    const read = toolOf('pms.get_reservation');
    if (!move || !read) throw new Error('Missing PMS tools');
    const pms = new Simulator(database.db, 'ten_pms00001', 'pms', data, now);
    const input = {
      reservationId: 'rsv-000000000001',
      from: '2026-11-28T10:00:00.000Z',
      to: '2026-11-29T10:00:00.000Z',
    };
    await pms.invoke(move, { ...input, unitId: 'unt-000000000002' }, 'z-first');
    await pms.invoke(move, { ...input, unitId: 'unt-000000000003' }, 'a-second');
    const receipt = await new Simulator(database.db, 'ten_pms00001', 'pms', data, now).invoke(
      read,
      { reservationId: input.reservationId },
      'read-latest',
    );
    expect(receipt.status).toBe('completed');
    expect(receipt.result?.unitId).toBe('unt-000000000003');
  });
  it('takes delayed simulated vendor outcomes through durable intake', async () => {
    const runtime = new ExecutionRuntime({
      db: database.db,
      env: { demoMode: false },
      pack: data,
      clock: { now: () => new Date(time) },
    } as AppDeps);
    const vendor = runtime.adapters('ten_vendor001').get('vendor');
    const tool = toolOf('vendor.book_technician');
    if (!tool) throw new Error('Missing vendor tool');
    const receipt = await vendor.invoke(
      tool,
      {
        reservationId: 'rsv-000000000001',
        unitId: 'unt-000000000001',
        description: 'Repair heating',
        amountEur: 50,
      },
      'vendor1',
    );
    expect(receipt.status).toBe('accepted');
    const [callback] = await database.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.tenantId, 'ten_vendor001'), eq(jobs.kind, 'simulator_callback')));
    if (!callback) throw new Error('Missing callback');
    expect(callback.nextRunAt > now()).toBe(true);
    time = callback.nextRunAt;
    await runtime.callback(callback);
    await runtime.callback(callback);
    const [correlate] = await database.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.tenantId, 'ten_vendor001'), eq(jobs.kind, 'intake_correlate')));
    if (!correlate) throw new Error('Missing callback intake');
    await runtime.processIntake(correlate);
    expect((await vendor.reconcile(receipt.providerRef))?.status).toBe('completed');
  });
  it('correlates repeat device alerts into one case with a durable next event', async () => {
    const runtime = new ExecutionRuntime({
      db: database.db,
      env: { demoMode: false },
      pack: data,
      clock: { now: () => new Date(time) },
    } as AppDeps);
    for (const eventId of ['battery1', 'battery2']) {
      await runtime.intake.accept({ tenantId: 'ten_device001' }, 'devices', 'device', {
        eventId,
        deviceId: 'slk-000000000001',
        kind: 'battery_low',
        observedAt: now(),
        unitId: 'unt-000000000001',
      });
    }
    const work = await database.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.tenantId, 'ten_device001'), eq(jobs.kind, 'intake_correlate')));
    for (const job of work) await runtime.processIntake(job);
    expect(
      await database.db
        .select()
        .from(caseSnapshots)
        .where(eq(caseSnapshots.tenantId, 'ten_device001')),
    ).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(caseWorkOutbox)
        .where(
          and(eq(caseWorkOutbox.tenantId, 'ten_device001'), eq(caseWorkOutbox.kind, 'next_event')),
        ),
    ).toHaveLength(1);
  });
  it('deduplicates unchanged detector sweeps across observation minutes', async () => {
    const detectorData = {
      ...data,
      smartLocks: () => [{ resourceId: 'sml-000000000001', batteryLevel: 10 }],
      units: () => [],
    } as unknown as ArbioDataSource;
    const runtime = new ExecutionRuntime({
      db: database.db,
      env: { demoMode: false },
      pack: detectorData,
      clock: { now: () => new Date(time) },
    } as AppDeps);
    await runtime.detect('ten_detect001');
    time = new Date(Date.parse(time) + 65000).toISOString();
    await runtime.detect('ten_detect001');
    expect(
      await database.db
        .select()
        .from(intakeEvents)
        .where(eq(intakeEvents.tenantId, 'ten_detect001')),
    ).toHaveLength(1);
  });
  it('persists intake and its outbox once, rejecting mismatched source replays', async () => {
    const intake = new IntakeService(database.db, now);
    const payload = { eventId: 'device-event-1', kind: 'battery_low' };
    const first = await intake.accept(context(), 'devices', 'device', payload);
    const duplicate = await intake.accept(context(), 'devices', 'device', payload);
    expect(first.duplicate).toBe(false);
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.intakeId).toBe(first.intakeId);
    expect(
      await database.db
        .select()
        .from(intakeEvents)
        .where(eq(intakeEvents.tenantId, context().tenantId)),
    ).toHaveLength(1);
    await expect(
      intake.accept(context(), 'devices', 'device', { ...payload, kind: 'tamper' }),
    ).rejects.toThrow('different content');
  });
  it('verifies exact HMAC v1 bytes, scopes and persistent signature replay rejection', async () => {
    const secret = 'test-only-intake-secret-0000000000000000';
    const clients = [
      {
        keyId: 'devices-1',
        clientId: 'devices',
        tenantId: context().tenantId,
        secret,
        scopes: ['intake:devices' as const],
      },
    ];
    const verify = serviceVerifier(database.db, clients, now);
    const timestamp = String(Math.floor(Date.parse(now()) / 1000));
    const body = '{"eventId":"battery-1"}';
    const path = '/v1/intake/device-events';
    const headers: Record<string, string> = {
      'X-Arbio-Key-Id': 'devices-1',
      'X-Arbio-Timestamp': timestamp,
      'X-Arbio-Signature': signIntake(secret, timestamp, 'POST', path, body),
    };
    const req = {
      method: 'POST',
      originalUrl: path,
      get: (name: string) => headers[name],
    } as unknown as Request;
    setRawBody(req, body);
    expect(await verify(req, operationById('ingestDeviceEvent'))).toBe('devices');
    await expect(verify(req, operationById('ingestDeviceEvent'))).rejects.toThrow('already used');
    setRawBody(req, `${body} `);
    await expect(verify(req, operationById('ingestDeviceEvent'))).rejects.toThrow(
      'Invalid intake signature',
    );
    setRawBody(req, body);
    headers['X-Arbio-Timestamp'] = String(Number(timestamp) + 1);
    headers['X-Arbio-Signature'] = signIntake(
      secret,
      String(Number(timestamp) + 1),
      'POST',
      path,
      body,
    );
    const limited = serviceVerifier(database.db, clients, now, 1);
    await expect(limited(req, operationById('ingestDeviceEvent'))).rejects.toThrow(
      'request limit exceeded',
    );
  });
});
