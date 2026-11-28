import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { events } from '../src/db/schema.js';

const ZERO = '0'.repeat(64);
const ONE = '1'.repeat(64);

const row = (position: number) => ({
  streamId: 's-1',
  seq: position,
  type: 'InternalNoteAdded',
  payload: { n: position },
  actorType: 'system',
  actorId: null,
  sessionId: null,
  mfaVerified: false,
  approvedBy: null,
  occurredAt: new Date('2026-11-28T10:00:00Z'),
  prevHash: position === 1 ? ZERO : ONE,
  hash: position === 1 ? ONE : '2'.repeat(64),
});

describe('migrations and append-only events table', () => {
  let database: Database;

  beforeAll(async () => {
    database = await createTestDatabase();
    await database.db.insert(events).values(row(1));
  });
  afterAll(() => database.close());

  it('applies migrations idempotently', async () => {
    await database.migrate();
    const res = await database.db.select().from(events);
    expect(res).toHaveLength(1);
  });

  it('rejects UPDATE on events via trigger, even for the superuser', async () => {
    await expect(database.db.update(events).set({ type: 'Forged' })).rejects.toThrow();
    await expect(database.exec(`UPDATE events SET type = 'Forged'`)).rejects.toThrow(
      /append-only: UPDATE/,
    );
  });

  it('rejects DELETE and TRUNCATE on events via trigger', async () => {
    await expect(database.exec('DELETE FROM events')).rejects.toThrow(/append-only: DELETE/);
    await expect(database.exec('TRUNCATE events CASCADE')).rejects.toThrow(/append-only: TRUNCATE/);
    expect(await database.db.select().from(events)).toHaveLength(1);
  });

  it('rejects a second row claiming the same predecessor (no forks)', async () => {
    await expect(
      database.db.insert(events).values({ ...row(2), prevHash: ZERO, hash: '3'.repeat(64) }),
    ).rejects.toThrow();
  });

  it('grants the app role SELECT + INSERT only on events (privileges, not just the trigger)', async () => {
    const roles = await database.db.execute(
      sql`select rolname from pg_roles where rolname = 'arbio_app'`,
    );
    // PGlite supports roles; on a managed DB without CREATEROLE the grants are skipped.
    expect(JSON.stringify(roles)).toContain('arbio_app');

    await database.exec('SET ROLE arbio_app');
    try {
      await expect(database.exec(`UPDATE events SET type = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(database.exec('DELETE FROM events')).rejects.toThrow(/permission denied/);
      await expect(database.exec('TRUNCATE events')).rejects.toThrow(/permission denied/);
      await database.db.insert(events).values(row(2));
      expect(await database.db.select().from(events)).toHaveLength(2);
    } finally {
      await database.exec('RESET ROLE');
    }
  });
});
