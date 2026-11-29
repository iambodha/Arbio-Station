import {
  actorRefOf,
  FollowupSchema,
  ScheduleFollowupRequestSchema,
} from '@arbio-station/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { CaseService } from '../cases/service.js';
import { ProblemError } from '../errors.js';
import { handle, paramOf, parseBody, requireIdempotencyKeyOf } from '../http/index.js';
import { canonicalJson } from '../store/canonical-json.js';
import { toolPage } from '../tools/page.js';
import { stableId } from '../tools/registry.js';
import { op, v1Router } from '../v1/kit.js';
import { enqueue } from './queue.js';
import { executionOf } from './runtime.js';
import { jobs } from './schema.js';

export const jobsRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const runtime = executionOf(deps);
  r.get(
    '/cases/:caseId/followups',
    op('listCaseFollowups'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const caseId = paramOf(req, 'caseId');
      await runtime.cases.snapshot(ctx, caseId);
      const rows = await deps.db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.tenantId, ctx.tenantId),
            eq(jobs.kind, 'followup_due'),
            sql`${jobs.payload}->>'caseId' = ${caseId}`,
          ),
        );
      const data = rows.map((j) => ({
        ...FollowupSchema.parse(j.payload.followup),
        status:
          j.status === 'cancelled' ? 'cancelled' : j.status === 'completed' ? 'fired' : 'scheduled',
        firedAt: j.status === 'completed' ? (j.payload.finishedAt ?? null) : null,
      }));
      return toolPage(req, data, (f) => f.id, ctx.tenantId);
    }),
  );
  r.post(
    '/cases/:caseId/followups',
    op('scheduleFollowup'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const caseId = paramOf(req, 'caseId');
      const s = await runtime.cases.snapshot(ctx, caseId);
      if (['resolved', 'failed', 'cancelled'].includes(s.case.state))
        throw new ProblemError('invalid_transition', 409, 'Cannot schedule terminal case');
      const body = parseBody(req, ScheduleFollowupRequestSchema);
      const key = `followup:${caseId}:${requireIdempotencyKeyOf(req)}`;
      const [existing] = await deps.db
        .select()
        .from(jobs)
        .where(and(eq(jobs.tenantId, ctx.tenantId), eq(jobs.idempotencyKey, key)));
      if (existing) {
        const f = FollowupSchema.parse(existing.payload.followup);
        if (
          canonicalJson({ kind: f.kind, dueAt: f.dueAt, description: f.description }) !==
          canonicalJson(body)
        )
          throw new ProblemError(
            'idempotency_key_reused',
            409,
            'Followup key reused with different content',
          );
        return {
          ...f,
          status:
            existing.status === 'cancelled'
              ? 'cancelled'
              : existing.status === 'completed'
                ? 'fired'
                : 'scheduled',
        };
      }
      if (Date.parse(body.dueAt) <= Date.parse(runtime.now()))
        throw new ProblemError('validation_failed', 400, 'Followup must be in the future');
      const id = stableId('fup', `${ctx.tenantId}:${key}`);
      const jobId = stableId('job', `${ctx.tenantId}:${key}`);
      const followup = FollowupSchema.parse({
        ...body,
        id,
        caseId,
        status: 'scheduled',
        createdBy: actorRefOf(ctx.actor),
        createdAt: runtime.now(),
        firedAt: null,
        jobId,
      });
      await deps.db.transaction(async (db) => {
        const writer = new CaseService({ ...runtime.cases.options, db });
        const snapshot = await writer.snapshot(ctx, caseId);
        await enqueue(db, ctx.tenantId, 'followup_due', key, { caseId, followup }, body.dueAt);
        await writer.execute(
          ctx,
          caseId,
          {
            type: 'add_note',
            note: {
              id: stableId('nte', `${id}:scheduled`),
              caseId,
              author: actorRefOf(ctx.actor),
              text: `Follow-up scheduled: ${body.description}; due ${body.dueAt}`,
              createdAt: runtime.now(),
            },
          },
          { ifMatch: snapshot.case.version },
        );
      });
      return followup;
    }, 201),
  );
  r.post(
    '/cases/:caseId/followups/:followupId/cancel',
    op('cancelFollowup'),
    handle(async (req, res) => {
      const ctx = await runtime.context(res);
      const caseId = paramOf(req, 'caseId');
      await runtime.cases.snapshot(ctx, caseId);
      const rows = await deps.db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.tenantId, ctx.tenantId),
            eq(jobs.kind, 'followup_due'),
            sql`${jobs.payload}->>'caseId' = ${caseId}`,
          ),
        );
      const job = rows.find(
        (j) =>
          j.payload.caseId === caseId &&
          (j.payload.followup as { id?: string })?.id === paramOf(req, 'followupId'),
      );
      if (!job) throw new ProblemError('not_found', 404, 'Followup not found');
      if (job.status !== 'pending' && job.status !== 'cancelled')
        throw new ProblemError('invalid_transition', 409, 'Followup already fired');
      await deps.db.transaction(async (db) => {
        const changed = await db
          .update(jobs)
          .set({ status: 'cancelled', payload: { ...job.payload, finishedAt: runtime.now() } })
          .where(
            and(eq(jobs.tenantId, ctx.tenantId), eq(jobs.id, job.id), eq(jobs.status, 'pending')),
          )
          .returning();
        if (!changed.length) {
          if (job.status !== 'cancelled')
            throw new ProblemError('invalid_transition', 409, 'Followup was already claimed');
          return;
        }
        const writer = new CaseService({ ...runtime.cases.options, db });
        const snapshot = await writer.snapshot(ctx, caseId);
        await writer.execute(
          ctx,
          caseId,
          {
            type: 'add_note',
            note: {
              id: stableId('nte', `${job.id}:cancelled`),
              caseId,
              author: actorRefOf(ctx.actor),
              text: `Follow-up cancelled: ${(job.payload.followup as { description: string }).description}`,
              createdAt: runtime.now(),
            },
          },
          { ifMatch: snapshot.case.version },
        );
      });
      return { ...(job.payload.followup as object), status: 'cancelled' };
    }),
  );
  return r;
};
