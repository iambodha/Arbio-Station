import { randomUUID } from 'node:crypto';
import { and, eq, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { stableId } from '../tools/registry.js';
import { jobs } from './schema.js';

export type Job = typeof jobs.$inferSelect;
export const enqueue = async (
  db: Db,
  tenantId: string,
  kind: string,
  key: string,
  payload: Record<string, unknown>,
  dueAt: string,
) => {
  const id = stableId('job', `${tenantId}:${key}`);
  await db
    .insert(jobs)
    .values({
      tenantId,
      id,
      kind,
      payload,
      status: 'pending',
      idempotencyKey: key,
      nextRunAt: new Date(dueAt).toISOString(),
    })
    .onConflictDoNothing();
  return id;
};

/** Lease token fences late completion from a worker whose lease has been reclaimed. */
export class JobQueue {
  constructor(
    readonly db: Db,
    readonly now: () => string,
    readonly leaseMs = 60000,
  ) {}
  async claim(): Promise<Job | null> {
    try {
      return await this.db.transaction(async (tx) => {
        const now = this.now();
        await tx
          .update(jobs)
          .set({
            status: 'failed',
            lastError: 'attempts_exhausted',
            leaseUntil: null,
            leaseToken: null,
            payload: sql`${jobs.payload} || ${JSON.stringify({ finishedAt: this.now() })}::jsonb`,
          })
          .where(
            and(
              sql`${jobs.attempts} >= 4`,
              or(
                eq(jobs.status, 'pending'),
                and(eq(jobs.status, 'running'), lte(jobs.leaseUntil, now)),
              ),
            ),
          );
        const [job] = await tx
          .select()
          .from(jobs)
          .where(
            and(
              lt(jobs.attempts, 4),
              or(
                and(eq(jobs.status, 'pending'), lte(jobs.nextRunAt, now)),
                and(eq(jobs.status, 'running'), lte(jobs.leaseUntil, now)),
              ),
              sql`(${jobs.kind} <> 'intake_correlate' OR NOT EXISTS (SELECT 1 FROM jobs AS active WHERE active.tenant_id = ${jobs.tenantId} AND active.kind = 'intake_correlate' AND active.status = 'running' AND active.id <> ${jobs.id}))`,
            ),
          )
          .orderBy(jobs.nextRunAt, jobs.id)
          .limit(1)
          .for('update', { skipLocked: true });
        if (!job) return null;
        const [claimed] = await tx
          .update(jobs)
          .set({
            status: 'running',
            attempts: sql`${jobs.attempts} + 1`,
            leaseToken: randomUUID(),
            leaseUntil: new Date(Date.parse(now) + this.leaseMs).toISOString(),
          })
          .where(and(eq(jobs.tenantId, job.tenantId), eq(jobs.id, job.id)))
          .returning();
        return claimed ?? null;
      });
    } catch (error) {
      // Drizzle wraps driver errors in cause. Roll back the racing intake claim and retry later.
      const cause =
        (error as { cause?: { code?: string; constraint?: string; constraint_name?: string } })
          .cause ?? (error as { code?: string; constraint?: string; constraint_name?: string });
      if (
        cause.code === '23505' &&
        (cause.constraint ?? cause.constraint_name) === 'jobs_intake_running_idx'
      )
        return null;
      throw error;
    }
  }
  async finish(job: Job, error?: string, retry = false) {
    if (!job.leaseToken) throw new Error('job_not_leased');
    await this.db
      .update(jobs)
      .set({
        status: error ? (retry && job.attempts < 4 ? 'pending' : 'failed') : 'completed',
        lastError: error ?? null,
        leaseUntil: null,
        leaseToken: null,
        payload: sql`${jobs.payload} || ${JSON.stringify({ finishedAt: this.now() })}::jsonb`,
        nextRunAt:
          error && retry && job.attempts < 4
            ? new Date(
                Date.parse(this.now()) + Math.min(300000, 1000 * 2 ** job.attempts),
              ).toISOString()
            : job.nextRunAt,
      })
      .where(
        and(
          eq(jobs.tenantId, job.tenantId),
          eq(jobs.id, job.id),
          eq(jobs.status, 'running'),
          eq(jobs.leaseToken, job.leaseToken),
        ),
      );
  }
}
