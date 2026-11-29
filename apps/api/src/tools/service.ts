import {
  ActionSchema,
  ApprovalSchema,
  actorRefOf,
  ProposeActionRequestSchema,
  type RequestContext,
  type ToolExecution,
  ToolExecutionSchema,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { CaseService } from '../cases/service.js';
import { canonicalJson } from '../store/canonical-json.js';
import { stableId, toolOf } from './registry.js';

export class ToolService {
  constructor(
    readonly cases: CaseService,
    readonly now: () => string,
  ) {}
  async detail(ctx: RequestContext, id: string) {
    const { action, snapshot } = await this.find(ctx, id);
    const history = await this.cases.actionHistory(ctx, action.caseId);
    const executions: ToolExecution[] = [];
    for (const {
      record: { event },
    } of history) {
      if (event.type === 'action.execution_started' && event.data.actionId === id)
        executions.push(
          ToolExecutionSchema.parse({
            id: event.data.executionId,
            tenantId: ctx.tenantId,
            actionId: id,
            attempt: event.data.attempt,
            toolId: action.toolId,
            adapterId: event.data.adapterId,
            adapterMode: event.data.adapterMode,
            idempotencyKey: action.idempotencyKey,
            jobId: event.data.jobId,
            status: 'started',
            startedAt: event.occurredAt,
            finishedAt: null,
            receipt: null,
            error: null,
          }),
        );
      if (event.type === 'action.provider_pending' && event.data.actionId === id) {
        const attempt = executions.find((e) => e.id === event.data.executionId);
        if (attempt) {
          attempt.status = 'provider_pending';
          attempt.receipt = event.data.receipt;
        }
      }
      if (
        (event.type === 'action.execution_confirmed' ||
          event.type === 'action.execution_failed' ||
          event.type === 'action.execution_unknown') &&
        event.data.actionId === id
      ) {
        const attempt = executions.find((e) => e.id === event.data.executionId);
        if (!attempt) continue;
        attempt.finishedAt = event.occurredAt;
        attempt.status =
          event.type === 'action.execution_confirmed'
            ? 'confirmed'
            : event.type === 'action.execution_failed'
              ? 'failed'
              : 'unknown';
        if (event.type === 'action.execution_confirmed' && event.data.proof.kind === 'receipt')
          attempt.receipt = event.data.proof.receipt;
        if (event.type === 'action.execution_failed') {
          attempt.error = event.data.failure;
          attempt.receipt = event.data.receipt;
        }
      }
    }
    const card = snapshot.approvals.find((a) => a.approvalId === action.approvalId);
    const approval = card
      ? ApprovalSchema.parse({
          id: card.approvalId,
          tenantId: ctx.tenantId,
          caseId: action.caseId,
          actionId: action.id,
          status: card.status,
          requiredApprover: card.requiredApprover,
          requestedAt: card.createdAt,
          expiresAt: card.expiresAt,
          decision: null,
        })
      : null;
    return { action, executions, approval };
  }
  async find(ctx: RequestContext, id: string) {
    return this.cases.findAction(ctx, id);
  }

  async propose(ctx: RequestContext, request: unknown, requestKey: string, runId?: string) {
    // Proposal, policy verdict, approval card and W3a's execution outbox commit together.
    // A process crash cannot strand a proposed action between these steps.
    return this.cases.options.db.transaction(async (tx) => {
      const writer = new CaseService({ ...this.cases.options, db: tx });
      return new ToolService(writer, this.now).#propose(ctx, request, requestKey, runId);
    });
  }
  async #propose(ctx: RequestContext, request: unknown, requestKey: string, runId?: string) {
    const body = ProposeActionRequestSchema.parse(request);
    const tool = toolOf(body.toolId);
    if (!tool) throw new OperationsError('validation_failed', 'Tool not registered');
    const input = tool.inputSchema.parse(body.input) as Record<string, unknown>;
    let s = await this.cases.snapshot(ctx, body.caseId);
    const id = stableId('act', `${ctx.tenantId}:${body.caseId}:${requestKey}`);
    let action = s.actions.find((a) => a.id === id);
    if (
      action &&
      (action.toolId !== tool.id ||
        canonicalJson(action.input) !== canonicalJson(input) ||
        action.rationale !== body.rationale)
    )
      throw new OperationsError(
        'validation_failed',
        'Idempotency key reused with different proposal',
      );
    if (!action) {
      action = ActionSchema.parse({
        id,
        tenantId: ctx.tenantId,
        caseId: body.caseId,
        problemId: body.problemId ?? null,
        toolId: tool.id,
        toolVersion: tool.version,
        input,
        inputPreview: tool.title,
        state: 'proposed',
        automationTier: tool.automationTier,
        policy: null,
        approvalId: null,
        proposedBy: actorRefOf(ctx.actor),
        runId: runId ?? (ctx.actor.kind === 'agent' ? ctx.actor.runId : null),
        rationale: body.rationale,
        evidenceIds: body.evidenceIds ?? [],
        idempotencyKey: tool.idempotencyKeyOf?.(input, id) ?? id,
        attempts: 0,
        lastExecutionId: null,
        proof: null,
        failure: null,
        createdAt: this.now(),
        updatedAt: this.now(),
      });
      await this.cases.execute(
        ctx,
        body.caseId,
        { type: 'propose_action', action },
        { ifMatch: s.case.version },
      );
      s = await this.cases.snapshot(ctx, body.caseId);
    }
    if (action.state === 'proposed')
      await this.cases.execute(
        ctx,
        body.caseId,
        { type: 'authorize_action', actionId: id },
        { ifMatch: s.case.version },
      );
    return (await this.find(ctx, id)).action;
  }
  async list(ctx: RequestContext, caseId?: string) {
    const snapshots = await this.cases.actionCases(ctx, caseId);
    return snapshots.flatMap((s) =>
      s.actions.map((action) => ({
        action,
        label: action.toolId,
        approvalId: action.approvalId,
        lastReceiptAt: action.proof?.kind === 'receipt' ? action.proof.receipt.receivedAt : null,
      })),
    );
  }
}
