import {
  actorRefOf,
  type DomainEvent,
  type RequestContext,
  ToolReceiptSchema,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { eq } from 'drizzle-orm';
import { caseWorkOutbox } from '../cases/schema.js';
import { CaseService, type CaseServiceCommand } from '../cases/service.js';
import type { Db } from '../db/client.js';
import type { AdapterRegistry } from '../integrations/registry.js';
import { scopesFor } from '../policy/service.js';
import { stableId, toolOf } from '../tools/registry.js';
import { enqueue, type Job, JobQueue } from './queue.js';

export const workerContext = (tenantId: string): RequestContext => {
  const actor = { kind: 'system', component: 'job_runner' } as const;
  return { tenantId, actor, scopes: scopesFor(actor), correlationId: stableId('cor', tenantId) };
};
export interface RunnerPorts {
  adapters(tenantId: string): AdapterRegistry;
  intake(job: Job): Promise<void>;
  callback(job: Job): Promise<void>;
  detectors(tenantId: string): Promise<void>;
  timers?(): Promise<void>;
  publishEvents?(tenantId: string, caseId: string, events: readonly DomainEvent[]): void;
}
export class JobRunner {
  readonly queue: JobQueue;
  constructor(
    readonly db: Db,
    readonly cases: CaseService,
    readonly ports: RunnerPorts,
    readonly now: () => string,
  ) {
    this.queue = new JobQueue(db, now);
  }
  async dispatch() {
    const tenants = await this.db
      .selectDistinct({ tenantId: caseWorkOutbox.tenantId })
      .from(caseWorkOutbox)
      .where(eq(caseWorkOutbox.status, 'pending'));
    for (const { tenantId } of tenants)
      await this.cases.dispatchWork(workerContext(tenantId), async (tx, work) => {
        await enqueue(tx, tenantId, work.kind, work.key, work.payload, work.dueAt);
      });
  }
  async once(): Promise<boolean> {
    await this.dispatch();
    const job = await this.queue.claim();
    if (!job) return false;
    try {
      await this.run(job);
      await this.queue.finish(job);
    } catch (error) {
      // Persist codes only: provider errors may contain credentials or guest PII.
      await this.queue.finish(
        job,
        error instanceof OperationsError ? error.code : 'job_attempt_failed',
        true,
      );
    }
    return true;
  }
  async run(job: Job) {
    if (job.kind === 'legacy_timers') {
      if (!this.ports.timers) throw new Error('timer_port_unconfigured');
      await this.ports.timers();
      await enqueue(
        this.db,
        job.tenantId,
        'legacy_timers',
        `timers:after:${job.id}`,
        {},
        new Date(Date.parse(this.now()) + 60000).toISOString(),
      );
      return;
    }
    if (job.kind === 'intake_correlate') return this.ports.intake(job);
    if (job.kind === 'simulator_callback') return this.ports.callback(job);
    if (job.kind === 'detector_sweep') {
      await this.ports.detectors(job.tenantId);
      await enqueue(
        this.db,
        job.tenantId,
        'detector_sweep',
        `detector:after:${job.id}`,
        {},
        new Date(Date.parse(this.now()) + 60000).toISOString(),
      );
      return;
    }
    const ctx = workerContext(job.tenantId);
    const caseId = String(job.payload.caseId);
    let snapshot = await this.cases.snapshot(ctx, caseId);
    const command = async (cmd: CaseServiceCommand) => {
      snapshot = await this.cases.snapshot(ctx, caseId);
      await this.cases.execute(ctx, caseId, cmd, { ifMatch: snapshot.case.version });
      snapshot = await this.cases.snapshot(ctx, caseId);
    };
    if (job.kind === 'followup_due') {
      if (['resolved', 'failed', 'cancelled'].includes(snapshot.case.state)) return;
      const followup = job.payload.followup as {
        id: string;
        description: string;
        createdBy: { kind: string; id: string };
      };
      const noteId = stableId('nte', job.id);
      if (snapshot.notes.some((n) => n.id === noteId)) return;
      // One transaction prevents a retry from assigning or announcing the reminder twice.
      const emitted: DomainEvent[] = [];
      await this.db.transaction(async (db) => {
        const writer = new CaseService({
          ...this.cases.options,
          db,
          onEvents: async (_tx, _c, records) => {
            for (const r of records) emitted.push(r.event);
          },
        });
        if (followup.createdBy.kind === 'staff') {
          await writer.execute(
            ctx,
            caseId,
            { type: 'assign_followup', staffId: followup.createdBy.id },
            { ifMatch: snapshot.case.version },
          );
          snapshot = await writer.snapshot(ctx, caseId);
        }
        await writer.execute(
          ctx,
          caseId,
          {
            type: 'add_note',
            note: {
              id: noteId,
              caseId,
              author: actorRefOf(ctx.actor),
              createdAt: this.now(),
              text: `Follow-up due for ${followup.createdBy.id}: ${followup.description}`,
            },
          },
          { ifMatch: snapshot.case.version },
        );
      });
      if (emitted.length > 0) this.ports.publishEvents?.(ctx.tenantId, caseId, emitted);
      return;
    }
    if (job.kind === 'next_event') {
      if (['resolved', 'failed', 'cancelled'].includes(snapshot.case.state)) return;
      if (job.kind === 'next_event' && snapshot.case.version !== job.payload.version) return;
      // Deadline expiry becomes an audited escalation, with another durable expected event.
      if (snapshot.case.state === 'needs_human') return;
      await command({
        type: 'transition',
        to: 'needs_human',
        reason: 'deadline_expired',
        nextEvent: {
          kind: 'human_action',
          dueAt: new Date(Date.parse(this.now()) + 3600000).toISOString(),
          description: 'Staff review of expired operational deadline',
          followupId: null,
        },
        waitingOn: null,
        escalation: {
          reason: 'provider_outage',
          detail: 'Operational deadline expired',
          raisedAt: this.now(),
          raisedBy: { kind: 'system', id: 'job_runner', displayName: null },
          routeToTeam: snapshot.case.owner.team,
          evidenceIds: [],
        },
        cancellation: null,
      });
      return;
    }
    if (!['execute_action', 'reconcile_action'].includes(job.kind))
      throw new Error('unsupported_job');
    let action = snapshot.actions.find((a) => a.id === job.payload.actionId);
    if (!action) throw new Error('action_not_found');
    const actionId = action.id;
    if (
      ['confirmed', 'rejected', 'cancelled'].includes(action.state) ||
      (action.state === 'provider_pending' && job.kind === 'execute_action') ||
      (action.state === 'failed' && job.payload.retryAuthorized !== true)
    )
      return;
    const tool = toolOf(action.toolId);
    if (!tool) throw new Error('unregistered_tool');
    const adapter = this.ports.adapters(job.tenantId).get(tool.capability);
    const status = adapter.status();
    const recordReceipt = async (raw: unknown) => {
      if (!action) throw new Error('action_not_found');
      const receipt = ToolReceiptSchema.parse(raw);
      if (receipt.adapterId !== status.adapterId || receipt.adapterMode !== status.mode)
        throw new Error('receipt_adapter_mismatch');
      tool.resultSchema.parse(receipt.result);
      if (receipt.status === 'completed')
        await command({
          type: 'confirm_action',
          actionId,
          proof: { kind: 'receipt', receipt: { ...receipt, status: 'completed' } },
        });
      else if (receipt.status === 'rejected')
        await command({
          type: 'fail_action',
          actionId,
          failure: {
            code: 'provider_rejected',
            message: 'Provider refused this action.',
            retryable: false,
          },
        });
      else if (receipt.status === 'accepted') {
        if (action.state !== 'provider_pending')
          await command({ type: 'pending_action', actionId, receipt });
        // A pending provider receipt never emits reconciliation work.
        const id = stableId('nte', `${action.id}:provider_pending`);
        if (!snapshot.notes.some((n) => n.id === id))
          await command({
            type: 'add_note',
            note: {
              id,
              caseId,
              author: actorRefOf(ctx.actor),
              text: `Provider request accepted; awaiting callback (${receipt.providerRef})`,
              createdAt: this.now(),
            },
          });
        if (snapshot.case.nextEvent?.kind !== 'provider_callback')
          await command({
            type: 'set_next_event',
            nextEvent: {
              kind: 'provider_callback',
              description: 'Awaiting provider confirmation',
              dueAt: new Date(Date.parse(this.now()) + 3600000).toISOString(),
              followupId: null,
            },
          });
      } else if (action.state !== 'unknown')
        await command({ type: 'unknown_action', actionId, reason: 'provider_pending' });
    };
    if (
      job.kind === 'reconcile_action' ||
      action.state === 'unknown' ||
      (action.state === 'executing' && tool.sideEffect === 'non_idempotent')
    ) {
      const receipt = await adapter.reconcile(action.idempotencyKey);
      if (action.state === 'executing' && !receipt)
        await command({ type: 'unknown_action', actionId: action.id, reason: 'connection_lost' });
      if (receipt) await recordReceipt(receipt);
      if (!receipt) throw new Error('reconciliation_pending');
      return;
    }
    if (
      action.state === 'authorized' ||
      (action.state === 'executing' &&
        job.attempts > 1 &&
        tool.retryClass === 'safe_retry' &&
        tool.sideEffect !== 'non_idempotent') ||
      (action.state === 'failed' &&
        job.payload.retryAuthorized === true &&
        tool.retryClass === 'safe_retry' &&
        tool.sideEffect !== 'non_idempotent')
    ) {
      if (action.automationTier === 'human_only') return;
      await command({
        type: 'start_action',
        actionId: action.id,
        executionId: stableId('tex', `${job.id}:${job.attempts}`),
        adapterId: status.adapterId,
        adapterMode: status.mode,
        retryAuthorized: job.payload.retryAuthorized === true,
        continuingAttempt: action.state === 'executing',
      });
      action = snapshot.actions.find((a) => a.id === actionId);
      if (!action) throw new Error('action_not_found');
    }
    if (action.state !== 'executing') return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const receipt = await Promise.race([
        adapter.invoke(
          tool,
          tool.inputSchema.parse(action.input) as Record<string, unknown>,
          action.idempotencyKey,
        ),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('adapter_timeout')), tool.timeoutMs);
        }),
      ]);
      await recordReceipt(receipt);
    } catch {
      if (tool.sideEffect === 'non_idempotent' || tool.retryClass !== 'safe_retry') {
        await command({ type: 'unknown_action', actionId: action.id, reason: 'timeout' });
      } else if (job.attempts >= 4) {
        await command({
          type: 'fail_action',
          actionId: action.id,
          failure: {
            code: 'attempts_exhausted',
            message: 'Provider attempts exhausted.',
            retryable: false,
          },
        });
      } else throw new Error('safe_retry');
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
  start(onError: () => void = () => {}): () => Promise<void> {
    let stopped = false;
    let active: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      if (stopped) return;
      stopped = true;
      active = this.once()
        .then(() => {})
        .catch(onError)
        .finally(() => {
          stopped = false;
        });
    }, 250);
    return async () => {
      clearInterval(timer);
      stopped = true;
      await active;
    };
  }
}
