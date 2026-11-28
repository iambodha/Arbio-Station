import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './client.js';
import { PERSONAL_DATA_KINDS, personalData } from './schema.js';

/**
 * Personal data (guest names, emails, phones) lives only here, referenced by id
 * (`pd-` + 16 hex). Events, read tables, logs and LLM context carry the id, never the value.
 * Erasure (GDPR) deletes the rows; the hash chain is untouched because events hold no values.
 */

export const PersonalDataKindSchema = z.enum(PERSONAL_DATA_KINDS);
export type PersonalDataKind = z.infer<typeof PersonalDataKindSchema>;

export const PersonalDataInputSchema = z.object({
  reservationId: z.string().regex(/^rsv-[0-9a-f]{12}$/),
  kind: PersonalDataKindSchema,
  value: z.string().min(1).max(500),
});
export type PersonalDataInput = z.infer<typeof PersonalDataInputSchema>;

export interface PersonalDataRecord extends PersonalDataInput {
  readonly id: string;
}

const newId = (): string => `pd-${randomBytes(8).toString('hex')}`;

/** Stores (or replaces) one value per reservation and kind; returns its id. */
export const putPersonalData = async (db: Db, input: PersonalDataInput): Promise<string> => {
  const v = PersonalDataInputSchema.parse(input);
  const [row] = await db
    .insert(personalData)
    .values({ id: newId(), ...v })
    .onConflictDoUpdate({
      target: [personalData.reservationId, personalData.kind],
      set: { value: v.value },
    })
    .returning({ id: personalData.id });
  if (!row) throw new Error('personal data insert returned no row');
  return row.id;
};

export const getPersonalData = async (db: Db, id: string): Promise<PersonalDataRecord | null> => {
  const [row] = await db.select().from(personalData).where(eq(personalData.id, id));
  return row
    ? { id: row.id, reservationId: row.reservationId, kind: row.kind, value: row.value }
    : null;
};

export const listPersonalDataForReservation = async (
  db: Db,
  reservationId: string,
): Promise<PersonalDataRecord[]> =>
  (await db.select().from(personalData).where(eq(personalData.reservationId, reservationId))).map(
    (row) => ({ id: row.id, reservationId: row.reservationId, kind: row.kind, value: row.value }),
  );

/** Erasure: deletes every personal value of a reservation; returns how many were removed. */
export const erasePersonalDataForReservation = async (
  db: Db,
  reservationId: string,
): Promise<number> =>
  (
    await db
      .delete(personalData)
      .where(eq(personalData.reservationId, reservationId))
      .returning({ id: personalData.id })
  ).length;
