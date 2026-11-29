import {
  actorRefOf,
  CaseSchema,
  type DomainEvent,
  ProblemSchema,
  type RequestContext,
  RuntimeModeSchema,
  TenantIdSchema,
} from '@arbio-station/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Response } from 'express';
import type { AppDeps } from '../app.js';
import { PACK_TENANT_ID } from '../auth/tenant.js';
import { CaseService } from '../cases/service.js';
import { operationsOf } from '../composition/operations.js';
import { CorrelationService, type InterpretedProblemSignal } from '../correlation/service.js';
import { reservations } from '../db/evidence-schema.js';
import { ProblemError } from '../errors.js';
import { intakeClients } from '../intake/hmac.js';
import { IntakeService } from '../intake/service.js';
import { type AdapterRegistry, simulators } from '../integrations/registry.js';
import { stableId } from '../tools/registry.js';
import type { ToolService } from '../tools/service.js';
import type { Job } from './queue.js';
import { pruneExecution } from './retention.js';
import { JobRunner, workerContext } from './runner.js';
import { adapterEffects, intakeEvents, jobs } from './schema.js';

export const executionTenant = () =>
  TenantIdSchema.parse(process.env.ARBIO_TENANT_ID ?? PACK_TENANT_ID);
export class ExecutionRuntime {
  readonly cases: CaseService;
  readonly tools: ToolService;
  readonly intake: IntakeService;
  readonly runner: JobRunner;
  readonly clients = intakeClients();
  readonly registries = new Map<string, AdapterRegistry>();
  readonly now: () => string;
  readonly mode = RuntimeModeSchema.parse(process.env.ARBIO_RUNTIME_MODE ?? 'simulation');
  constructor(readonly deps: AppDeps) {
    this.now = () => (deps.station?.demoClock() ?? deps.clock).now().toISOString();
    if (deps.env.demoMode && this.mode !== 'simulation')
      throw new Error('Demo requires simulation runtime');
    if (this.mode !== 'simulation')
      throw new Error('Provider adapters unconfigured: only explicit simulation is available');
    const operations = operationsOf(deps);
    this.cases = operations.cases;
    this.tools = operations.tools;
    this.intake = new IntakeService(deps.db, this.now);
    this.runner = new JobRunner(
      deps.db,
      this.cases,
      {
        adapters: (tenantId) => this.adapters(tenantId),
        intake: (job) => this.processIntake(job),
        callback: (job) => this.callback(job),
        detectors: (tenantId) => this.detect(tenantId),
        timers: async () => {
          await this.deps.station?.current().tick();
        },
        publishEvents: (tenantId, caseId, events) => {
          operations.events.publish(tenantId, caseId, events);
        },
      },
      this.now,
    );
  }
  adapters(tenantId: string) {
    let registry = this.registries.get(tenantId);
    if (!registry) {
      if (!this.deps.pack)
        throw new ProblemError('adapter_unavailable', 503, 'Operational data source unavailable');
      registry = simulators(this.deps.db, tenantId, this.deps.pack, this.now);
      this.registries.set(tenantId, registry);
    }
    return registry;
  }
  async context(res: Response): Promise<RequestContext> {
    const p = res.locals.principal;
    if (p?.kind !== 'staff')
      throw new ProblemError('unauthenticated', 401, 'Staff session required');
    return operationsOf(this.deps).context(res);
  }
  async callback(job: Job) {
    const adapterId = String(job.payload.adapterId);
    const providerRef = String(job.payload.providerRef);
    await this.intake.accept({ tenantId: job.tenantId }, 'simulator', 'provider_callback', {
      schemaVersion: 1,
      callbackId: `sim:${providerRef}`,
      adapterId,
      providerRef,
      status: job.payload.status,
      occurredAt: job.nextRunAt,
      detail:
        job.payload.outcome === 'declined'
          ? 'Simulated vendor declined'
          : 'Simulated provider accepted; ETA attached',
      payload: { outcome: job.payload.outcome ?? 'accepted', etaAt: job.payload.etaAt ?? null },
    });
  }
  async processIntake(job: Job) {
    // Correlation, case events and the durable job checkpoint share one commit.
    const emitted: { tenantId: string; caseId: string; event: DomainEvent }[] = [];
    await this.deps.db.transaction(async (db) => {
      const cases = new CaseService({
        ...this.cases.options,
        db,
        onEvents: async (_tx, ctx, records) => {
          for (const r of records) {
            emitted.push({ tenantId: ctx.tenantId, caseId: r.snapshot.case.id, event: r.event });
          }
        },
      });
      await this.processIntakeTransaction(job, db, cases);
    });
    if (emitted.length > 0) {
      const hub = operationsOf(this.deps).events;
      const byCase = new Map<string, { tenantId: string; caseId: string; events: DomainEvent[] }>();
      for (const item of emitted) {
        const key = `${item.tenantId}:${item.caseId}`;
        const group = byCase.get(key) ?? {
          tenantId: item.tenantId,
          caseId: item.caseId,
          events: [],
        };
        group.events.push(item.event);
        byCase.set(key, group);
      }
      for (const group of byCase.values()) {
        hub.publish(group.tenantId, group.caseId, group.events);
      }
    }
  }
  private async processIntakeTransaction(job: Job, db: AppDeps['db'], cases: CaseService) {
    const [checkpoint] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.tenantId, job.tenantId), eq(jobs.id, job.id)))
      .for('update');
    if (checkpoint?.payload.correlation || checkpoint?.payload.callbackApplied) return;
    const [row] = await db
      .select()
      .from(intakeEvents)
      .where(
        and(
          eq(intakeEvents.tenantId, job.tenantId),
          eq(intakeEvents.id, String(job.payload.intakeId)),
        ),
      );
    if (!row) throw new Error('intake_missing');
    const p = row.payload;
    const ctx = workerContext(job.tenantId);
    if (row.kind === 'provider_callback') {
      const [effect] = await db
        .select()
        .from(adapterEffects)
        .where(
          and(
            eq(adapterEffects.tenantId, job.tenantId),
            sql`${adapterEffects.receipt}->>'providerRef' = ${String(p.providerRef)}`,
            sql`${adapterEffects.receipt}->>'adapterId' = ${String(p.adapterId)}`,
          ),
        )
        .limit(1);
      if (!effect) throw new Error('provider_reference_unknown');
      if (row.clientId !== 'simulator') throw new Error('simulator_callback_source_mismatch');
      if (effect.receipt.result?.status === 'cancelled') return;
      const payload = (p.payload ?? {}) as Record<string, unknown>;
      const declined = p.status === 'failed' || payload.outcome === 'declined';
      const receipt = {
        ...effect.receipt,
        // A work-order creation receipt remains valid even if the vendor later declines.
        status:
          effect.receipt.status === 'accepted' && p.status === 'completed'
            ? ('completed' as const)
            : effect.receipt.status,
        result: {
          ...effect.receipt.result,
          providerOutcome: payload.outcome ?? p.status,
          etaAt: payload.etaAt ?? null,
          deliveryStatus: p.status,
        },
      };
      await db
        .update(adapterEffects)
        .set({ receipt })
        .where(and(eq(adapterEffects.tenantId, job.tenantId), eq(adapterEffects.key, effect.key)));
      let found: Awaited<ReturnType<CaseService['findAction']>> | undefined;
      try {
        found = await cases.findAction(ctx, effect.key, true);
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'not_found')
          throw error;
      }
      if (found) {
        let snapshot = found.snapshot;
        const action = found.action;
        const command = async (cmd: Parameters<CaseService['execute']>[2]) => {
          await cases.execute(ctx, action.caseId, cmd, { ifMatch: snapshot.case.version });
          snapshot = await cases.snapshot(ctx, action.caseId);
        };
        const text = `${String(p.adapterId).startsWith('comms.') ? 'Communication delivery' : 'Vendor'} ${String(payload.outcome ?? p.status)}; action ${action.id}; provider ${String(p.providerRef)}${payload.etaAt ? `; ETA ${String(payload.etaAt)}` : ''}`;
        await command({
          type: 'add_note',
          note: {
            id: stableId('nte', row.id),
            caseId: action.caseId,
            author: actorRefOf(ctx.actor),
            text,
            createdAt: this.now(),
          },
        });
        if (['executing', 'provider_pending', 'unknown'].includes(action.state)) {
          if (declined)
            await command({
              type: 'fail_action',
              actionId: action.id,
              failure: {
                code: 'provider_declined',
                message: 'Vendor declined the request',
                retryable: false,
              },
            });
          else if (receipt.status === 'completed')
            await command({
              type: 'confirm_action',
              actionId: action.id,
              proof: { kind: 'receipt', receipt: { ...receipt, status: 'completed' } },
            });
        }
        if (
          declined &&
          !['resolved', 'failed', 'cancelled', 'needs_human'].includes(snapshot.case.state)
        )
          await command({
            type: 'transition',
            to: 'needs_human',
            reason: 'provider_declined',
            waitingOn: null,
            nextEvent: {
              kind: 'human_action',
              description: 'Arrange an alternative provider',
              dueAt: this.now(),
              followupId: null,
            },
            escalation: {
              reason: 'provider_outage',
              detail: 'Vendor declined the request',
              raisedAt: this.now(),
              raisedBy: actorRefOf(ctx.actor),
              routeToTeam: snapshot.case.owner.team,
              evidenceIds: [],
            },
          });
        else if (declined && snapshot.case.state === 'needs_human')
          await command({
            type: 'set_next_event',
            nextEvent: {
              kind: 'human_action',
              description: 'Arrange an alternative provider after decline',
              dueAt: this.now(),
              followupId: null,
            },
          });
        else if (
          !declined &&
          !String(p.adapterId).startsWith('comms.') &&
          payload.etaAt &&
          !['resolved', 'failed', 'cancelled'].includes(snapshot.case.state)
        )
          await command({
            type: 'set_next_event',
            nextEvent: {
              kind: 'provider_callback',
              description: 'Expected provider arrival or completion',
              dueAt: String(payload.etaAt),
              followupId: null,
            },
          });
      }
      await db
        .update(jobs)
        .set({ payload: { ...job.payload, callbackApplied: true } })
        .where(and(eq(jobs.tenantId, job.tenantId), eq(jobs.id, job.id)));
      return;
    }
    const refs = (p.refs ?? {}) as Record<string, unknown>;
    let reservationId = (p.reservationId ?? refs.reservationId ?? p.reservationHint ?? null) as
      | string
      | null;
    const unitId = String(
      p.unitId ??
        refs.unitId ??
        (reservationId ? this.deps.pack?.reservation(reservationId)?.unitResourceId : '') ??
        '',
    );
    const observed = String(p.observedAt ?? p.occurredAt ?? p.receivedAt ?? row.receivedAt);
    if (
      row.kind === 'device' &&
      (Date.parse(observed) > Date.parse(this.now()) + 60000 ||
        Date.parse(this.now()) - Date.parse(observed) > 24 * 3600000)
    )
      throw new Error('stale_device_event');
    if (row.kind === 'device' && !this.deps.pack?.smartLock(String(p.deviceId)))
      throw new Error('unknown_device');
    if (
      row.kind === 'device' &&
      unitId &&
      !this.deps.pack?.unitIdsForLock(String(p.deviceId)).includes(unitId)
    )
      throw new Error('device_unit_mismatch');
    if (unitId && !this.deps.pack?.unit(unitId)) throw new Error('unknown_unit');
    if (!reservationId && unitId) {
      const atDate = new Date(Number.isNaN(Date.parse(observed)) ? this.now() : observed);
      if (typeof this.deps.pack?.activeAndUpcoming === 'function') {
        const stays = this.deps.pack.activeAndUpcoming(
          { unitId },
          atDate,
          new Date(atDate.getTime() + 86_400_000),
        );
        reservationId =
          stays.find((s) => s.relation === 'in_stay')?.reservation.resourceId ??
          stays[0]?.reservation.resourceId ??
          null;
      }
      if (!reservationId) {
        const dbStays = await db
          .select({
            id: reservations.id,
            lifecycleState: reservations.lifecycleState,
            checkInAt: reservations.checkInAt,
            checkOutAt: reservations.checkOutAt,
          })
          .from(reservations)
          .where(and(eq(reservations.tenantId, job.tenantId), eq(reservations.unitId, unitId)))
          .orderBy(asc(reservations.checkInAt));
        const active =
          dbStays.find(
            (r) =>
              !['cancelled', 'expired', 'no_show'].includes(r.lifecycleState) &&
              r.checkInAt.getTime() <= atDate.getTime() &&
              r.checkOutAt.getTime() > atDate.getTime(),
          ) ??
          dbStays.find(
            (r) =>
              !['cancelled', 'expired', 'no_show'].includes(r.lifecycleState) &&
              r.checkInAt.getTime() <= atDate.getTime() + 86_400_000 &&
              r.checkOutAt.getTime() > atDate.getTime(),
          );
        reservationId = active?.id ?? null;
      }
    }
    // Ordinary PMS updates, normal readings and free text are observations. W2 must interpret
    // ambiguous text before it can establish a concrete new problem fingerprint.
    const fingerprintKnown =
      (row.kind === 'device' && !['online', 'reading'].includes(String(p.kind))) ||
      (row.clientId === 'detector' &&
        ['double_booking', 'cleaning_conflict'].includes(String(p.kind)));
    const signal: InterpretedProblemSignal = {
      intent: 'report_problem',
      reservationId,
      caseId: (refs.caseId as string) ?? null,
      problemId: null,
      evidenceIds: [],
      fingerprint:
        unitId && fingerprintKnown
          ? {
              category:
                row.kind === 'device'
                  ? 'access'
                  : p.kind === 'double_booking'
                    ? 'double_booking'
                    : p.kind === 'cleaning_conflict'
                      ? 'cleaning'
                      : 'other',
              object: {
                kind: row.kind === 'device' ? 'device' : 'service',
                ref: String(p.deviceId ?? refs.providerRef ?? p.kind),
                label: String(p.deviceId ?? p.kind),
              },
              location: {
                unitId,
                buildingId: this.deps.pack?.buildingIdOf(unitId) ?? null,
                room: null,
              },
              symptom: p.kind === 'battery_low' ? 'lock battery low' : String(p.kind),
              observedFrom: observed,
              observedUntil: null,
              key: null,
            }
          : null,
    };
    const correlation = new CorrelationService(
      {
        problems: (c, r) => cases.problems(c, r),
        incidents: async () => [],
        saveIncident: async () => {
          throw new Error('incident_repository_unconfigured');
        },
      },
      this.now,
      (prefix) => stableId(prefix, row.id),
    );
    // Serialize producers for one tenant so concurrent alerts cannot allocate duplicate cases.
    {
      const result = await correlation.correlate(ctx, signal);
      if (
        (result.decision === 'new_problem' || result.decision === 'related') &&
        result.caseId &&
        result.problemId &&
        signal.fingerprint
      ) {
        const now = this.now();
        const propertyId = this.deps.pack?.propertyIdOf(unitId) ?? null;
        const problem = ProblemSchema.parse({
          id: result.problemId,
          tenantId: job.tenantId,
          caseId: result.caseId,
          status: 'active',
          title: `${p.kind}: ${unitId}`,
          fingerprint: signal.fingerprint,
          facts: {
            summary: 'Intake signal requires operational review',
            symptoms: [String(p.kind)],
            selfHelpTried: [],
            guestImpact: null,
            vulnerableGuests: false,
            safetyRisk: false,
          },
          reservationId,
          unitId,
          propertyId,
          incidentId: result.incidentId,
          duplicateOfProblemId: null,
          verifierId: `${signal.fingerprint.category}@1`,
          resolutionId: null,
          reportCount: 1,
          firstReportedAt: now,
          lastReportedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        const c = CaseSchema.parse({
          id: result.caseId,
          tenantId: job.tenantId,
          title: problem.title,
          state: 'new',
          priority: 'medium',
          category: signal.fingerprint.category,
          primaryProblemId: problem.id,
          problemIds: [problem.id],
          incidentId: result.incidentId,
          scope: {
            reservationIds: reservationId ? [reservationId] : [],
            unitIds: [unitId],
            propertyId,
            buildingId: signal.fingerprint.location.buildingId,
          },
          owner: {
            team:
              this.deps.pack?.resolveUnit(unitId)?.region.propertyManagementTeam ??
              'property_management_de',
            assigneeStaffId: null,
          },
          pendingHandover: null,
          agentMode: 'autonomous',
          waitingOn: null,
          escalation: null,
          nextEvent: {
            kind: 'agent_step',
            description: 'Review intake signal',
            dueAt: new Date(Date.parse(now) + 300000).toISOString(),
            followupId: null,
          },
          sla: { dueAt: new Date(Date.parse(now) + 3600000).toISOString(), risk: 'on_track' },
          conversationIds: [],
          cancellation: null,
          resolutionId: null,
          legacyTicketId: null,
          createdAt: now,
          updatedAt: now,
          version: 1,
        });
        await cases.execute(ctx, c.id, { type: 'open', case: c, problem }, { ifMatch: 0 });
      }
      await db
        .update(jobs)
        .set({ payload: { ...job.payload, correlation: result } })
        .where(and(eq(jobs.tenantId, job.tenantId), eq(jobs.id, job.id)));
    }
  }
  async detect(tenantId: string) {
    await pruneExecution(this.deps.db, this.now());
    const data = this.deps.pack;
    if (!data) throw new Error('detector_data_unavailable');
    const bucket = Math.floor(Date.parse(this.now()) / 60000);
    const observedAt = new Date(bucket * 60000).toISOString();
    for (const lock of data.smartLocks())
      if (lock.batteryLevel !== null && lock.batteryLevel < 20) {
        for (const unitId of data.unitIdsForLock(lock.resourceId))
          await this.intake.accept(
            { tenantId },
            'detector',
            'device',
            {
              eventId: `${lock.resourceId}:${unitId}:battery:${lock.batteryLevel}`,
              schemaVersion: 1,
              deviceId: lock.resourceId,
              deviceKind: 'smart_lock',
              kind: 'battery_low',
              observedAt,
              unitId,
              batteryLevel: lock.batteryLevel,
            },
            true,
          );
      }
    for (const unit of data.units()) {
      const stays = data.activeAndUpcoming(
        { unitId: unit.resourceId },
        new Date(this.now()),
        new Date(Date.parse(this.now()) + 86400000),
      );
      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: data.resolveUnit(unit.resourceId)?.timeZone ?? 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(this.now()));
      const arrivals = data.arrivalsOn(unit.resourceId, localDate);
      const pendingCleaning = data
        .jobsForUnit(unit.resourceId)
        .filter(
          (j) =>
            j.department === 'housekeeping' &&
            j.status !== 'finished' &&
            j.scheduledDate !== null &&
            j.scheduledDate <= localDate,
        );
      for (const arrival of arrivals)
        if (
          pendingCleaning.length &&
          data.reservationTimes(arrival).checkInAt.getTime() - Date.parse(this.now()) <= 2 * 3600000
        )
          await this.intake.accept(
            { tenantId },
            'detector',
            'external',
            {
              eventId: `cleaning:${arrival.resourceId}`,
              kind: 'cleaning_conflict',
              occurredAt: observedAt,
              refs: { unitId: unit.resourceId, reservationId: arrival.resourceId },
              text: 'Arrival is near and scheduled cleaning is unfinished',
            },
            true,
          );
      for (let i = 0; i < stays.length; i++)
        for (let j = i + 1; j < stays.length; j++) {
          const a = stays[i],
            b = stays[j];
          if (!a || !b) continue;
          if (a.times.checkInAt < b.times.checkOutAt && b.times.checkInAt < a.times.checkOutAt)
            await this.intake.accept(
              { tenantId },
              'detector',
              'external',
              {
                eventId: `overlap:${a.reservation.resourceId}:${b.reservation.resourceId}`,
                kind: 'double_booking',
                occurredAt: observedAt,
                refs: { unitId: unit.resourceId, reservationId: a.reservation.resourceId },
                text: 'Overlapping reservations require review',
              },
              true,
            );
        }
    }
  }
}
const runtimes = new WeakMap<object, ExecutionRuntime>();
export const executionOf = (deps: AppDeps): ExecutionRuntime => {
  let runtime = runtimes.get(deps.db);
  if (!runtime) {
    runtime = new ExecutionRuntime(deps);
    runtimes.set(deps.db, runtime);
  }
  return runtime;
};
