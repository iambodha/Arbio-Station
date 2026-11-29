import {
  type Approval,
  ApprovalCardPageSchema,
  ApprovalCardSchema,
  ApprovalDecisionResultSchema,
  ApprovalIdSchema,
  type ApprovalStatusSchema,
  ApproveRequestSchema,
  BatchApproveRequestSchema,
  BatchApproveResultSchema,
  type DomainEvent,
  ModifyApprovalRequestSchema,
  OptionalNoteRequestSchema,
  ReasonRequestSchema,
  type RequestContext,
} from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import {
  contractOf,
  pageOfArray,
  parseOperationQuery,
  problemOf,
  route,
} from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { ProblemError } from '../errors.js';
import { parseBody, parseParams, sendPage } from '../http/index.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';
import { approvalCardForViewer, mayApprove } from './service.js';

type Card = OperationsSnapshot['approvals'][number];
type Decision = 'approve' | 'reject' | 'take_over';

const approvalIdOf = (req: Request): string =>
  parseParams(req, z.object({ approvalId: ApprovalIdSchema })).approvalId;

/** ApprovalCard (+ the decision event, when this request decided it) → the Approval entity. */
const approvalOf = (
  s: OperationsSnapshot,
  card: Card,
  events: readonly DomainEvent[],
): Approval => {
  const decided = events.find(
    (e) => e.type === 'approval.decided' && e.data.approvalId === card.approvalId,
  );
  return {
    id: card.approvalId,
    tenantId: s.case.tenantId,
    caseId: card.caseId,
    actionId: card.action.actionId,
    status: card.status,
    requiredApprover: card.requiredApprover,
    requestedAt: card.createdAt,
    expiresAt: card.expiresAt,
    decision:
      decided?.type === 'approval.decided'
        ? {
            outcome: decided.data.outcome,
            decidedBy: decided.data.decidedBy,
            decidedAt: decided.occurredAt,
            note: decided.data.note,
            modifiedInput: decided.data.modifiedInput,
          }
        : null,
  } as Approval;
};

/**
 * v1 routes of the `policy` module (x-module: policy in docs/api/openapi.yaml).
 * Owner: W3 operations (policy engine, approvals, learning governance). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const policyRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const { cases } = ops;

  /** decide_approval on the approval's case at its current version (CAS in the service). */
  const decide = async (
    ctx: RequestContext,
    approvalId: string,
    decision: Decision,
    note: string | null,
  ) => {
    const { snapshot, card } = await cases.approval(ctx, approvalId);
    // The core also allows rejecting / taking over an expired card (it cancels the action).
    if (card.status !== 'pending' && !(card.status === 'expired' && decision !== 'approve')) {
      throw new ProblemError('approval_not_pending', 409, `Approval is ${card.status}`);
    }
    const result = await cases.execute(
      ctx,
      snapshot.case.id,
      { type: 'decide_approval', approvalId, decision, note },
      { ifMatch: snapshot.case.version },
    );
    const after = await cases.approval(ctx, approvalId);
    const action = after.snapshot.actions.find((a) => a.id === after.card.action.actionId);
    if (!action) throw new Error('approval without action');
    return contractOf(ApprovalDecisionResultSchema, {
      approval: approvalOf(after.snapshot, after.card, result.events),
      action,
      eventIds: result.eventIds,
    });
  };

  const decision = <S extends z.ZodType<{ note?: string; reason?: string }>>(
    body: S,
    kind: Decision,
  ) =>
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const approvalId = approvalIdOf(req);
      const input = parseBody(req, body);
      return decide(ctx, approvalId, kind, input.note ?? input.reason ?? null);
    });

  r.get(
    '/approvals',
    op('listApprovals'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        status?: z.infer<typeof ApprovalStatusSchema>[];
        caseId?: string;
        team?: string;
        mine?: 'true' | 'false';
      }>(req, 'listApprovals');
      const statuses = q.status ? new Set(q.status) : null;
      const cards = (await cases.approvals(ctx))
        .filter(
          ({ snapshot, card }) =>
            (!statuses || statuses.has(card.status)) &&
            (!q.caseId || card.caseId === q.caseId) &&
            (!q.team || snapshot.case.owner.team === q.team) &&
            (q.mine !== 'true' ||
              (card.status === 'pending' && mayApprove(ctx, card.requiredApprover))),
        )
        .map(({ card }) => approvalCardForViewer(ctx, card))
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) || a.approvalId.localeCompare(b.approvalId),
        );
      const { cursor: _cursor, limit: _limit, ...filter } = q;
      sendPage(res, ApprovalCardPageSchema, pageOfArray(cards, q, ['approvals', filter]));
    }),
  );

  r.get(
    '/approvals/:approvalId',
    op('getApproval'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { card } = await cases.approval(ctx, approvalIdOf(req));
      return contractOf(ApprovalCardSchema, approvalCardForViewer(ctx, card));
    }),
  );

  r.post(
    '/approvals/:approvalId/approve',
    op('approveApproval'),
    decision(ApproveRequestSchema, 'approve'),
  );
  r.post(
    '/approvals/:approvalId/modify',
    op('modifyApproval'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const approvalId = approvalIdOf(req);
      const body = parseBody(req, ModifyApprovalRequestSchema);
      const { snapshot, card } = await cases.approval(ctx, approvalId);
      if (card.status !== 'pending') {
        throw new ProblemError('approval_not_pending', 409, `Approval is ${card.status}`);
      }
      const result = await cases.execute(
        ctx,
        snapshot.case.id,
        {
          type: 'decide_approval',
          approvalId,
          decision: 'approve',
          note: body.note,
          modifiedInput: body.input,
        },
        { ifMatch: snapshot.case.version },
      );
      const after = await cases.approval(ctx, approvalId);
      const action = after.snapshot.actions.find((a) => a.id === after.card.action.actionId);
      if (!action) throw new Error('approval without action');
      return contractOf(ApprovalDecisionResultSchema, {
        approval: approvalOf(after.snapshot, after.card, result.events),
        action,
        eventIds: result.eventIds,
      });
    }),
  );
  r.post(
    '/approvals/:approvalId/reject',
    op('rejectApproval'),
    decision(ReasonRequestSchema, 'reject'),
  );
  r.post(
    '/approvals/:approvalId/take-over',
    op('takeOverApproval'),
    decision(OptionalNoteRequestSchema, 'take_over'),
  );

  /**
   * S-014: only homogeneous (same tool as the first eligible card), low-risk (tier `approval`,
   * not four-eyes) pending approvals are approved; every other item is refused on its own.
   */
  r.post(
    '/approvals/batch-approve',
    op('batchApproveApprovals'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const body = parseBody(req, BatchApproveRequestSchema);
      let toolId: string | null = null;
      const results = [];
      for (const approvalId of body.approvalIds) {
        try {
          const { card } = await cases.approval(ctx, approvalId);
          const lowRisk =
            card.status === 'pending' &&
            card.action.automationTier === 'approval' &&
            card.requiredApprover.kind !== 'finops_and_senior';
          toolId ??= lowRisk ? card.action.toolId : null;
          if (!lowRisk || card.action.toolId !== toolId) {
            throw new ProblemError(
              'unprocessable',
              422,
              'Only homogeneous low-risk approvals can be batch-approved',
            );
          }
          const decided = await decide(ctx, approvalId, 'approve', body.note ?? null);
          results.push({
            approvalId,
            ok: true,
            status: 200,
            errorType: null,
            actionId: decided.action.id,
          });
        } catch (error) {
          const problem = problemOf(error);
          if (!(problem instanceof ProblemError)) throw error;
          results.push({
            approvalId,
            ok: false,
            status: problem.status,
            errorType: problem.type,
            actionId: null,
          });
        }
      }
      return contractOf(BatchApproveResultSchema, { results });
    }),
  );

  // TODO(W3a): learning suggestions have no store or generator yet (A-023).
  r.get('/learning/suggestions', op('listLearningSuggestions'), notImplemented);
  r.post(
    '/learning/suggestions/:suggestionId/approve',
    op('approveLearningSuggestion'),
    notImplemented,
  );
  r.post(
    '/learning/suggestions/:suggestionId/reject',
    op('rejectLearningSuggestion'),
    notImplemented,
  );
  return r;
};
