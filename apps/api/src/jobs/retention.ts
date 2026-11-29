import { and, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { detectorConditions, intakeEvents, jobs } from './schema.js';

/** Thirty-day execution history; case audit and provider idempotency evidence are retained. */
export async function pruneExecution(db: Db, now: string) {
  const cutoff = new Date(Date.parse(now) - 30 * 86400000).toISOString();
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('arbio.execution_retention_before', ${cutoff}, true)`);
    await tx.delete(intakeEvents).where(
      and(
        lt(intakeEvents.receivedAt, cutoff),
        sql`EXISTS (SELECT 1 FROM jobs j WHERE j.tenant_id = ${intakeEvents.tenantId}
        AND j.kind = 'intake_correlate' AND j.payload->>'intakeId' = ${intakeEvents.id}
        AND j.status IN ('completed', 'cancelled') AND j.payload->>'finishedAt' < ${cutoff})`,
      ),
    );
    await tx
      .delete(jobs)
      .where(
        and(
          sql`${jobs.status} IN ('completed', 'cancelled')`,
          sql`${jobs.payload}->>'finishedAt' < ${cutoff}`,
        ),
      );
    await tx.delete(detectorConditions).where(lt(detectorConditions.seenAt, cutoff));
  });
}
