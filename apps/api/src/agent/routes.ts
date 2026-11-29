import {
  type AgentRun,
  AgentRunAcceptedSchema,
  type AgentRunStatusSchema,
  AgentRunSummaryPageSchema,
  AgentRunSummarySchema,
  AgentRunViewSchema,
  actorRefOf,
  ConversationTurnPageSchema,
  ConversationTurnSchema,
  CopilotMessageAcceptedSchema,
  OptionalReasonRequestSchema,
  PostCopilotMessageRequestSchema,
  type RequestContext,
  RunIdSchema,
  StartAgentRunRequestSchema,
} from '@arbio-station/contracts';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import {
  caseIdOf,
  contractOf,
  pageOfArray,
  parseOperationQuery,
  route,
} from '../composition/http.js';
import { operationsOf, runSummaryOf } from '../composition/operations.js';
import { ProblemError } from '../errors.js';
import { parseBody, parseParams, sendPage, streamFrames } from '../http/index.js';
import { op, v1Router } from '../v1/kit.js';
import { AgentError } from './errors.js';
import { sanitizeText } from './sanitize.js';

/** How long cancelAgentRun waits for the run to stop before answering with its current state. */
const CANCEL_SETTLE_MS = 2_000;

const runIdOf = (req: Request): string => parseParams(req, z.object({ runId: RunIdSchema })).runId;

const sameActor = (ctx: RequestContext, run: AgentRun): boolean => {
  const me = actorRefOf(ctx.actor);
  return run.requestedBy.kind === me.kind && run.requestedBy.id === me.id;
};

/**
 * Who may see a run, given the cases the caller may read: a run on a case follows the case's
 * tenant/team access (CaseService.snapshot rule); a copilot run is additionally its requester's
 * own conversation; a run without a case only its requester's.
 */
const visible = (ctx: RequestContext, run: AgentRun, readableCases: ReadonlySet<string>) =>
  (run.trigger.kind !== 'copilot_message' || sameActor(ctx, run)) &&
  (run.caseId ? readableCases.has(run.caseId) : sameActor(ctx, run));

/**
 * v1 routes of the `agent` module (x-module: agent in docs/api/openapi.yaml).
 * Owner: W2 intelligence (the one planner, runs, copilot). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const agentRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const { cases, intelligence, runs, copilot } = ops;
  const keepAlive = deps.heartbeatMs ? { keepAliveMs: deps.heartbeatMs } : {};

  /** The runs of `list` the caller may see (filtered before any pagination). */
  const visibleRuns = async (ctx: RequestContext, list: readonly AgentRun[]) => {
    const readable = await cases.visibleCaseIds(
      ctx,
      list.flatMap((run) => (run.caseId ? [run.caseId] : [])),
    );
    return list.filter((run) => visible(ctx, run, readable));
  };

  /** One run, or 404 when it is not visible (another team's or tenant's case: no existence leak). */
  const visibleRun = async (ctx: RequestContext, runId: string) => {
    const view = await intelligence.getRun(ctx, runId);
    if ((await visibleRuns(ctx, [view.run])).length === 0)
      throw new AgentError('NOT_FOUND', 'run not found');
    return view;
  };

  /** Runs `fn`, then waits until the run wrote a terminal frame (at most `ms`). */
  const untilSettled = async (runId: string, ms: number, fn: () => Promise<unknown>) => {
    let release = () => {};
    const stopped = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      const unsubscribe = runs.subscribe((e) => {
        if (
          e.runId === runId &&
          (e.frame.type === 'run.completed' || e.frame.type === 'run.failed')
        )
          resolve();
      });
      release = () => {
        clearTimeout(timer);
        unsubscribe();
      };
    });
    try {
      await fn();
      await stopped;
    } finally {
      release();
    }
  };

  /** 202 = durably accepted (ADR 0005): the run continues; progress streams on its events. */
  r.post(
    '/cases/:caseId/agent-runs',
    op('startAgentRun'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const body = parseBody(req, StartAgentRunRequestSchema);
      await cases.snapshot(ctx, caseId);
      const handle = await intelligence.startRun(ctx, {
        subject: { caseId },
        purpose: body.purpose,
        trigger: {
          kind: 'staff_instruction',
          ref: res.locals.requestId ?? null,
          instruction: body.instruction ?? null,
        },
      });
      return contractOf(AgentRunAcceptedSchema, {
        run: runSummaryOf(handle.started),
        cursor: `${handle.runId}:000001`,
      });
    }, 202),
  );

  r.get(
    '/agent-runs',
    op('listAgentRuns'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        caseId?: string;
        conversationId?: string;
        status?: z.infer<typeof AgentRunStatusSchema>;
      }>(req, 'listAgentRuns');
      const list = (
        await visibleRuns(ctx, await intelligence.listRuns(ctx, { caseId: q.caseId ?? null }))
      )
        .filter(
          (run) =>
            (!q.conversationId || run.conversationId === q.conversationId) &&
            (!q.status || run.status === q.status),
        )
        .reverse()
        .map(runSummaryOf);
      const { cursor: _cursor, limit: _limit, ...filter } = q;
      sendPage(res, AgentRunSummaryPageSchema, pageOfArray(list, q, ['runs', filter]));
    }),
  );

  r.get(
    '/agent-runs/:runId',
    op('getAgentRun'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      return contractOf(AgentRunViewSchema, await visibleRun(ctx, runIdOf(req)));
    }),
  );

  r.get(
    '/agent-runs/:runId/events',
    op('streamAgentRunEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const runId = runIdOf(req);
      await visibleRun(ctx, runId);
      await streamFrames(
        req,
        res,
        {
          replay: (cursor) => runs.replay((run) => run.id === runId, cursor),
          subscribe: (listener) =>
            runs.subscribe((e) => {
              if (e.runId === runId) listener(e.frame);
            }),
        },
        keepAlive,
      );
    }),
  );

  r.post(
    '/agent-runs/:runId/cancel',
    op('cancelAgentRun'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const runId = runIdOf(req);
      parseBody(req, OptionalReasonRequestSchema);
      await visibleRun(ctx, runId);
      await untilSettled(runId, CANCEL_SETTLE_MS, () => intelligence.cancelRun(ctx, runId));
      const { run } = await intelligence.getRun(ctx, runId);
      return contractOf(AgentRunSummarySchema, runSummaryOf(run));
    }),
  );

  /**
   * The case copilot: one staff_copilot conversation per staff member and case (in-memory
   * transcript until `conversations` owns it), the same planner, context and tools. A repeated
   * clientMessageId replays the original acceptance instead of starting a second run.
   */
  r.post(
    '/cases/:caseId/copilot/messages',
    op('postCopilotMessage'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const body = parseBody(req, PostCopilotMessageRequestSchema);
      if (ctx.actor.kind !== 'staff') throw new ProblemError('forbidden', 403);
      await cases.snapshot(ctx, caseId);
      const conversationId = copilot.conversationIdOf(ctx.tenantId, ctx.actor.staffId, caseId);
      const key = `${conversationId}:${body.clientMessageId}`;
      const accepted = (runId: string, cursor: string) =>
        contractOf(CopilotMessageAcceptedSchema, {
          conversationId,
          turnId: body.clientMessageId,
          runId,
          cursor,
        });
      const replay = copilot.accepted.get(key);
      if (replay) return accepted(replay.runId, replay.cursor);
      // SEC-005: secrets typed into the copilot reach neither the transcript nor model context.
      const text = sanitizeText(body.text).text;
      const previous = copilot
        .turns(conversationId)
        .slice(-10)
        .map((t) => ({ speaker: t.speaker, text: t.text.original }));
      const at = ops.now();
      copilot.add(
        ConversationTurnSchema.parse({
          id: body.clientMessageId,
          conversationId,
          revision: 1,
          speaker: 'staff',
          speakerRef: actorRefOf(ctx.actor),
          text: { original: text, language: null, translation: null },
          final: true,
          signal: null,
          about: { caseId, problemId: null },
          observedAt: at,
          acceptedAt: at,
          audio: null,
          asr: null,
          supersedesRevision: null,
          supersededByRevision: null,
          attachmentIds: [],
        }),
      );
      const handle = await intelligence.postCopilotMessage(ctx, caseId, {
        conversationId,
        clientMessageId: body.clientMessageId,
        text,
        previous,
      });
      copilot.accepted.set(key, { runId: handle.runId, cursor: handle.cursor });
      return accepted(handle.runId, handle.cursor);
    }, 202),
  );

  r.get(
    '/cases/:caseId/copilot/messages',
    op('listCopilotMessages'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery(req, 'listCopilotMessages');
      if (ctx.actor.kind !== 'staff') throw new ProblemError('forbidden', 403);
      await cases.snapshot(ctx, caseId);
      const conversationId = copilot.conversationIdOf(ctx.tenantId, ctx.actor.staffId, caseId);
      sendPage(
        res,
        ConversationTurnPageSchema,
        pageOfArray(copilot.turns(conversationId), q, ['copilot', conversationId]),
      );
    }),
  );

  r.get(
    '/cases/:caseId/copilot/events',
    op('streamCopilotEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      await cases.snapshot(ctx, caseId);
      const mine = (run: AgentRun) =>
        run.caseId === caseId && run.trigger.kind === 'copilot_message' && sameActor(ctx, run);
      await streamFrames(
        req,
        res,
        {
          replay: (cursor) => runs.replay(mine, cursor),
          subscribe: (listener) =>
            runs.subscribe((e) => {
              const run = runs.runOf(e.runId);
              if (run && mine(run)) listener(e.frame);
            }),
        },
        keepAlive,
      );
    }),
  );
  return r;
};
