import { createHash } from 'node:crypto';
import { IntakeAckSchema, type RequestContext } from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { ProblemError } from '../errors.js';
import { enqueue } from '../jobs/queue.js';
import { detectorConditions, intakeEvents } from '../jobs/schema.js';
import { canonicalJson } from '../store/canonical-json.js';
import { stableId } from '../tools/registry.js';

export class IntakeService {
  constructor(
    readonly db: Db,
    readonly now: () => string,
  ) {}
  async accept(
    ctx: Pick<RequestContext, 'tenantId'>,
    clientId: string,
    kind: string,
    payload: Record<string, unknown>,
    conditionDedupe = false,
  ) {
    const sourceId = payload.eventId ?? payload.messageId ?? payload.callbackId;
    if (typeof sourceId !== 'string' || !sourceId || sourceId.length > 200)
      throw new ProblemError('validation_failed', 400, 'Source event id required');
    const eventId = sourceId;
    const digest = createHash('sha256').update(canonicalJson(payload)).digest('hex');
    const id = stableId('itk', `${ctx.tenantId}:${clientId}:${eventId}`);
    return this.db.transaction(async (tx) => {
      if (conditionDedupe) {
        if (clientId !== 'detector') throw new Error('condition_dedupe_requires_detector');
        const insertedCondition = await tx
          .insert(detectorConditions)
          .values({ tenantId: ctx.tenantId, eventId, receivedAt: this.now(), seenAt: this.now() })
          .onConflictDoNothing()
          .returning();
        if (!insertedCondition.length) {
          const [condition] = await tx
            .update(detectorConditions)
            .set({ seenAt: this.now() })
            .where(
              and(
                eq(detectorConditions.tenantId, ctx.tenantId),
                eq(detectorConditions.eventId, eventId),
              ),
            )
            .returning();
          return IntakeAckSchema.parse({
            accepted: true,
            intakeId: id,
            duplicate: true,
            receivedAt: condition?.receivedAt,
            links: { conversationId: null, turnId: null, caseIds: [] },
          });
        }
      }
      const inserted = await tx
        .insert(intakeEvents)
        .values({
          tenantId: ctx.tenantId,
          clientId,
          eventId,
          id,
          kind,
          payload,
          digest,
          receivedAt: this.now(),
        })
        .onConflictDoNothing()
        .returning();
      const [row] = await tx
        .select()
        .from(intakeEvents)
        .where(
          and(
            eq(intakeEvents.tenantId, ctx.tenantId),
            eq(intakeEvents.clientId, clientId),
            eq(intakeEvents.eventId, eventId),
          ),
        );
      if (!row || (!conditionDedupe && row.digest !== digest) || row.kind !== kind)
        throw new ProblemError(
          'idempotency_key_reused',
          409,
          'Source event id was reused with different content',
        );
      await enqueue(
        tx,
        ctx.tenantId,
        'intake_correlate',
        `intake:${id}`,
        { intakeId: id },
        row.receivedAt,
      );
      return IntakeAckSchema.parse({
        accepted: true,
        intakeId: row.id,
        duplicate: !inserted.length,
        receivedAt: row.receivedAt,
        links: { conversationId: null, turnId: null, caseIds: [] },
      });
    });
  }
}
