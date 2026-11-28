import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './client.js';
import { INTAKE_KINDS, intakeLog } from './schema.js';

/**
 * Intake log repository: idempotency receipts and the non-event inputs the station replays
 * after a restart (occupancy changes, cleaning-plan changes). Insert and read only.
 */

export const IntakeKindSchema = z.enum(INTAKE_KINDS);
export type IntakeKind = z.infer<typeof IntakeKindSchema>;

export const IntakeEntrySchema = z.object({
  key: z.string().min(1).max(300),
  kind: IntakeKindSchema,
  ticketId: z.string().nullable(),
  /** Resource ids and dates only (never names, guest text or codes). */
  payload: z.json().nullable(),
  receivedAt: z.iso.datetime({ offset: true }),
});
export type IntakeEntry = z.infer<typeof IntakeEntrySchema>;

const fromRow = (r: typeof intakeLog.$inferSelect): IntakeEntry =>
  IntakeEntrySchema.parse({
    key: r.key,
    kind: r.kind,
    ticketId: r.ticketId,
    payload: r.payload ?? null,
    receivedAt: r.receivedAt.toISOString(),
  });

export const findIntake = async (db: Db, key: string): Promise<IntakeEntry | null> => {
  const [row] = await db.select().from(intakeLog).where(eq(intakeLog.key, key));
  return row ? fromRow(row) : null;
};

/** Idempotent per key: a second insert with the same key is ignored. */
export const recordIntake = async (db: Db, entry: IntakeEntry): Promise<void> => {
  const e = IntakeEntrySchema.parse(entry);
  await db
    .insert(intakeLog)
    .values({ ...e, receivedAt: new Date(e.receivedAt) })
    .onConflictDoNothing({ target: intakeLog.key });
};

/** Entries of these kinds in the order they were received. */
export const listIntake = async (
  db: Db,
  kinds: readonly IntakeKind[],
): Promise<readonly IntakeEntry[]> =>
  (
    await db
      .select()
      .from(intakeLog)
      .where(inArray(intakeLog.kind, [...kinds]))
      .orderBy(asc(intakeLog.seq))
  ).map(fromRow);
