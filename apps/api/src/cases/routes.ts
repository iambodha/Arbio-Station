import { randomBytes } from 'node:crypto';
import {
  AddCaseNoteRequestSchema,
  actorRefOf,
  CancelCaseRequestSchema,
  CaseCommandResultSchema,
  CaseNotePageSchema,
  CaseNoteSchema,
  type CaseState,
  CaseWorkspaceSchema,
  EmptyRequestSchema,
  EscalateCaseRequestSchema,
  type NextEvent,
  OperationsRowPageSchema,
  OperationsViewSchema,
  OptionalReasonRequestSchema,
  type Priority,
  type ProblemCategory,
  ReasonRequestSchema,
  type RequestContext,
  SavedViewPageSchema,
  SetAgentModeRequestSchema,
  TimelineItemPageSchema,
} from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';
import type { Router } from 'express';
import type { z } from 'zod';
import type { AppDeps } from '../app.js';
import { caseFrameOf } from '../composition/case-events.js';
import {
  caseIdOf,
  contractOf,
  expectVersion,
  fullCase,
  ifMatchOf,
  pageOfArray,
  parseOperationQuery,
  route,
  setEtag,
} from '../composition/http.js';
import { operationsOf, runSummaryOf } from '../composition/operations.js';
import { caseTranscriptItems } from '../conversations/index.js';
import { ProblemError } from '../errors.js';
import { parseBody, resumeCursorOf, sendPage, streamFrames } from '../http/index.js';
import { notImplemented, op, v1Router } from '../v1/kit.js';
import type { CaseServiceCommand } from './service.js';

const HOUR_MS = 3_600_000;
const BUILT_IN_VIEWS_AT = '2026-11-01T00:00:00.000Z';
/** Case stream replay reads case_history in pages of this many events. */
const STREAM_PAGE_SIZE = 500;

/** The case stream cursor is the event seq of the case (decimal). */
const seqOf = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  if (!/^\d{1,9}$/.test(cursor))
    throw new ProblemError('cursor_invalid', 400, 'Invalid stream cursor');
  return Number(cursor);
};

/**
 * v1 routes of the `cases` module (x-module: cases in docs/api/openapi.yaml).
 * Owner: W3 operations (case service, projections for the operations table/workspace). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const casesRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const { cases } = ops;
  const keepAlive = deps.heartbeatMs ? { keepAliveMs: deps.heartbeatMs } : {};

  /**
   * A case command: body → service command built from the current snapshot → execute with the
   * If-Match version (stale → 412; absent → the version just read, still compare-and-swap).
   */
  const command = <S extends z.ZodType>(
    body: S,
    build: (ctx: RequestContext, s: OperationsSnapshot, body: z.infer<S>) => CaseServiceCommand,
  ) =>
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const input = parseBody(req, body);
      const ifMatch = ifMatchOf(req);
      const s = await cases.snapshot(ctx, caseId);
      const result = await cases.execute(ctx, caseId, build(ctx, s, input), {
        ifMatch: expectVersion(ifMatch, s.case.version),
      });
      const updated = fullCase(result.case);
      setEtag(res, updated.version);
      return contractOf(CaseCommandResultSchema, { case: updated, eventIds: result.eventIds });
    });

  const noteOf = (ctx: RequestContext, caseId: string, text: string) => ({
    id: `nte_${randomBytes(16).toString('hex')}`,
    caseId,
    author: actorRefOf(ctx.actor),
    text,
    createdAt: ops.now(),
  });

  const humanDue = (s: OperationsSnapshot): string =>
    s.case.sla.dueAt ??
    s.case.nextEvent?.dueAt ??
    new Date(Date.parse(ops.now()) + HOUR_MS).toISOString();

  r.get(
    '/cases',
    op('listCases'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        view?: z.infer<typeof OperationsViewSchema>;
        state?: CaseState[];
        priority?: Priority[];
        category?: ProblemCategory[];
        propertyId?: string;
        propertyIds?: string[];
        assigneeIds?: string[];
        aiState?: string[];
        buildingId?: string;
        team?: string;
        assignee?: string;
        q?: string;
        sort?: 'priority' | 'sla' | 'updated' | 'created';
        order?: 'asc' | 'desc';
      }>(req, 'listCases');
      const page = await cases.operationsRows(ctx, {
        ...(q.view ? { view: q.view } : {}),
        ...(q.state ? { states: q.state } : {}),
        ...(q.priority ? { priorities: q.priority } : {}),
        ...(q.category ? { categories: q.category } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.propertyIds ? { propertyIds: q.propertyIds } : {}),
        ...(q.assigneeIds ? { assigneeIds: q.assigneeIds } : {}),
        ...(q.aiState ? { aiStates: q.aiState } : {}),
        ...(q.buildingId ? { buildingId: q.buildingId } : {}),
        ...(q.team ? { team: q.team } : {}),
        ...(q.assignee ? { assignee: q.assignee } : {}),
        ...(q.q ? { q: q.q } : {}),
        ...(q.sort ? { sort: q.sort } : {}),
        ...(q.order ? { order: q.order } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      });
      sendPage(res, OperationsRowPageSchema, page);
    }),
  );

  const workspace = route(async (req, res) => {
    const ctx = await ops.context(res);
    const caseId = caseIdOf(req);
    const workspace = await cases.workspace(ctx, caseId);
    const runs = await ops.intelligence.listRuns(ctx, { caseId });
    const planRuns = runs.filter((run) => run.trigger.kind !== 'copilot_message');
    const active = planRuns.filter((run) => run.status === 'running' || run.status === 'queued');
    const last = planRuns.at(-1);
    // The transcript of the linked conversations (case access was checked just above).
    const transcript = await ops.conversations.forCase(ctx, caseId);
    const messages = caseTranscriptItems(transcript.conversations, transcript.turns);
    setEtag(res, workspace.case.version);
    return contractOf(CaseWorkspaceSchema, {
      ...workspace,
      conversations: transcript.conversations,
      recentTurns: transcript.turns.slice(-50),
      timeline: {
        ...workspace.timeline,
        data: [...workspace.timeline.data, ...messages].sort((a, b) =>
          a.at === b.at ? 0 : a.at < b.at ? 1 : -1,
        ),
      },
      agent: {
        ...workspace.agent,
        activeRunId: active.at(-1)?.id ?? null,
        lastRun: last ? runSummaryOf(last) : null,
      },
    });
  });
  r.get('/cases/:caseId', op('getCaseWorkspace'), workspace);
  r.get('/cases/:caseId/workspace', op('getCaseWorkspaceAlias'), workspace);

  r.get(
    '/cases/:caseId/timeline',
    op('listCaseTimeline'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery<{ kind?: string[] }>(req, 'listCaseTimeline');
      const page = await cases.timeline(ctx, caseId, q.cursor, q.limit);
      // Kinds are derived per event, so the filter applies within each page (pages may be short).
      const kinds = q.kind ? new Set(q.kind) : null;
      sendPage(res, TimelineItemPageSchema, {
        ...page,
        data: kinds ? page.data.filter((item) => kinds.has(item.kind)) : page.data,
      });
    }),
  );

  r.get(
    '/cases/:caseId/events',
    op('streamCaseEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      seqOf(resumeCursorOf(req));
      await cases.snapshot(ctx, caseId);
      /** The durable backlog after `afterSeq`, page by page until a short page (caught up). */
      async function* backlog(afterSeq: number) {
        let seq = afterSeq;
        while (true) {
          const page = await cases.events(ctx, caseId, seq, STREAM_PAGE_SIZE);
          for (const event of page) yield caseFrameOf(event);
          const last = page.at(-1);
          if (!last || page.length < STREAM_PAGE_SIZE) return;
          seq = last.seq;
        }
      }
      await streamFrames(
        req,
        res,
        {
          replay: (cursor) => backlog(seqOf(cursor)),
          subscribe: (listener) => ops.events.subscribeCase(ctx.tenantId, caseId, listener),
        },
        keepAlive,
      );
    }),
  );

  r.get(
    '/events',
    op('streamStaffEvents'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      await streamFrames(
        req,
        res,
        {
          replay: (cursor) => ops.events.notices(ctx.tenantId, cursor),
          subscribe: (listener) => ops.events.subscribeNotices(ctx.tenantId, listener),
        },
        keepAlive,
      );
    }),
  );

  // TODO(W3a/packages/tickets): the case core has no assignment, handover, agent-mode or
  // subticket commands yet; these stay 501 until decideCase supports them.
  r.post(
    '/cases/:caseId/claim',
    op('claimCase'),
    command(EmptyRequestSchema, () => ({ type: 'claim' })),
  );
  r.post(
    '/cases/:caseId/release',
    op('releaseCase'),
    command(OptionalReasonRequestSchema, (_ctx, _s, body) => ({
      type: 'release',
      reason: body.reason ?? null,
    })),
  );
  r.post('/cases/:caseId/handover', op('handoverCase'), notImplemented);
  r.post('/cases/:caseId/handover/accept', op('acceptHandover'), notImplemented);
  r.post('/cases/:caseId/handover/decline', op('declineHandover'), notImplemented);

  r.post(
    '/cases/:caseId/escalate',
    op('escalateCase'),
    command(EscalateCaseRequestSchema, (ctx, s, body) => ({
      type: 'transition',
      to: 'needs_human',
      reason: 'escalated_by_staff',
      nextEvent: {
        kind: 'human_action',
        description: 'A human must act on the escalation',
        dueAt: humanDue(s),
        followupId: null,
      },
      waitingOn: null,
      escalation: {
        reason: body.reason,
        detail: body.detail,
        raisedBy: actorRefOf(ctx.actor),
        raisedAt: ops.now(),
        routeToTeam: body.routeToTeam ?? s.case.owner.team,
        evidenceIds: [],
      },
      cancellation: null,
    })),
  );

  r.post(
    '/cases/:caseId/cancel',
    op('cancelCase'),
    command(
      CancelCaseRequestSchema.refine((b) => b.reason !== 'duplicate' || !!b.duplicateOfCaseId, {
        path: ['duplicateOfCaseId'],
        message: 'Required when reason = duplicate',
      }),
      (_ctx, _s, body) => ({
        type: 'transition',
        to: 'cancelled',
        reason: 'cancelled_by_staff',
        nextEvent: null,
        waitingOn: null,
        escalation: null,
        cancellation: {
          reason: body.reason,
          duplicateOfCaseId: body.duplicateOfCaseId ?? null,
          note: body.note ?? null,
        },
      }),
    ),
  );

  r.post(
    '/cases/:caseId/reopen',
    op('reopenCase'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const body = parseBody(req, ReasonRequestSchema);
      const ifMatch = ifMatchOf(req);
      const s = await cases.snapshot(ctx, caseId);
      const nextEvent: NextEvent = {
        kind: s.case.agentMode === 'autonomous' ? 'agent_step' : 'human_action',
        description: 'Re-investigate the reopened case',
        dueAt: new Date(Date.parse(ops.now()) + HOUR_MS).toISOString(),
        followupId: null,
      };
      // The transition carries a reason code; the staff member's words go on the record as a
      // note — in the same command, so both commit under one compare-and-swap (or neither).
      const result = await cases.execute(
        ctx,
        caseId,
        { type: 'reopen', nextEvent, note: noteOf(ctx, caseId, `Reopened: ${body.reason}`) },
        { ifMatch: expectVersion(ifMatch, s.case.version) },
      );
      const updated = fullCase(result.case);
      setEtag(res, updated.version);
      return contractOf(CaseCommandResultSchema, { case: updated, eventIds: result.eventIds });
    }),
  );

  r.post(
    '/cases/:caseId/agent-mode',
    op('setCaseAgentMode'),
    command(SetAgentModeRequestSchema, (_ctx, _s, body) => ({
      type: 'set_agent_mode',
      mode: body.mode,
      reason: body.reason ?? null,
    })),
  );
  r.post(
    '/cases/:caseId/subtickets/:subticketId/complete',
    op('completeSubticket'),
    notImplemented,
  );

  r.post(
    '/cases/:caseId/notes',
    op('addCaseNote'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const body = parseBody(req, AddCaseNoteRequestSchema);
      const s = await cases.snapshot(ctx, caseId);
      const result = await cases.execute(
        ctx,
        caseId,
        { type: 'add_note', note: noteOf(ctx, caseId, body.text) },
        { ifMatch: s.case.version },
      );
      const added = result.events.find((e) => e.type === 'case.note_added');
      if (added?.type !== 'case.note_added') throw new Error('add_note produced no note');
      setEtag(res, fullCase(result.case).version);
      res.status(201).json(contractOf(CaseNoteSchema, added.data.note));
    }),
  );

  r.get(
    '/cases/:caseId/notes',
    op('listCaseNotes'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery(req, 'listCaseNotes');
      const s = await cases.snapshot(ctx, caseId);
      sendPage(res, CaseNotePageSchema, pageOfArray(s.notes, q, ['notes', caseId]));
    }),
  );

  r.get(
    '/case-views',
    op('listSavedViews'),
    route(async (req, res) => {
      const q = parseOperationQuery(req, 'listSavedViews');
      // Built-in views only. TODO(W3a/W1): persisted saved views need a table (createSavedView).
      const views = OperationsViewSchema.options.map((view) => ({
        id: `vw_builtin${view.replaceAll('_', '')}`,
        name: view.replaceAll('_', ' '),
        query: { view },
        shared: true,
        builtIn: true,
        createdBy: null,
        createdAt: BUILT_IN_VIEWS_AT,
      }));
      sendPage(res, SavedViewPageSchema, pageOfArray(views, q, 'views'));
    }),
  );
  r.post('/case-views', op('createSavedView'), notImplemented);
  r.delete('/case-views/:viewId', op('deleteSavedView'), notImplemented);
  return r;
};
