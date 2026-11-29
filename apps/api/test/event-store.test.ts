import { POLICY_STREAM_ID, SimulatedClock } from '@arbio-station/tickets';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { events } from '../src/db/schema.js';
import {
  type AppendedEvent,
  createCaseEventStore,
  createDomainEventStore,
  createLearningEventStore,
} from '../src/store/postgres-event-store.js';
import { CASE_A, CASE_B, learningEvent, noteEvent, notes } from './helpers/events.js';

describe('PostgresEventStore (EventStore port)', () => {
  let database: Database;

  beforeEach(async () => {
    database = await createTestDatabase();
  });
  afterEach(() => database.close());

  it('appends and loads a stream in seq order, validated', async () => {
    const store = createCaseEventStore(database.db);
    expect(await store.append(CASE_A, 0, notes(CASE_A, 1, 2))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await store.append(CASE_A, 2, notes(CASE_A, 3, 1))).toMatchObject({ ok: true });
    const loaded = await store.load(CASE_A);
    expect(loaded.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(loaded[0]).toEqual(noteEvent(CASE_A, 1));
    expect(await store.load(CASE_B)).toEqual([]);
  });

  it('stores envelope columns for the audit (actor type derived from source)', async () => {
    const store = createCaseEventStore(database.db, {
      clock: new SimulatedClock('2026-11-28T10:30:00Z'),
    });
    await store.append(CASE_A, 0, [noteEvent(CASE_A, 1)]);
    const [row] = await database.db.select().from(events);
    expect(row).toMatchObject({
      streamId: CASE_A,
      seq: 1,
      type: 'InternalNoteAdded',
      actorType: 'staff',
      actorId: 'lena.hartmann',
      sessionId: 'ses-1',
      mfaVerified: true,
      approvedBy: null,
      prevHash: '0'.repeat(64),
    });
    expect(row?.recordedAt.toISOString()).toBe('2026-11-28T10:30:00.000Z');
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns CONCURRENCY_CONFLICT when expectedVersion is stale', async () => {
    const store = createCaseEventStore(database.db);
    await store.append(CASE_A, 0, notes(CASE_A, 1, 1));
    const res = await store.append(CASE_A, 0, [noteEvent(CASE_A, 1, 'again')]);
    expect(res).toMatchObject({ ok: false, error: { code: 'CONCURRENCY_CONFLICT' } });
    expect(await store.load(CASE_A)).toHaveLength(1);
  });

  it('lets exactly one of two concurrent writers win', async () => {
    const store = createCaseEventStore(database.db);
    const [a, b] = await Promise.all([
      store.append(CASE_A, 0, [noteEvent(CASE_A, 1, 'writer a')]),
      store.append(CASE_A, 0, [noteEvent(CASE_A, 1, 'writer b')]),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect([a, b].find((r) => !r.ok)).toMatchObject({ error: { code: 'CONCURRENCY_CONFLICT' } });
  });

  it('rejects invalid events, wrong stream and wrong seq with VALIDATION_FAILED', async () => {
    const store = createCaseEventStore(database.db);
    const wrongSeq = await store.append(CASE_A, 0, [noteEvent(CASE_A, 2)]);
    const wrongStream = await store.append(CASE_A, 0, [noteEvent(CASE_B, 1)]);
    const broken = { ...noteEvent(CASE_A, 1), type: 'NotAnEvent' };
    // @ts-expect-error deliberately invalid input crossing the boundary
    const invalid = await store.append(CASE_A, 0, [broken]);
    for (const r of [wrongSeq, wrongStream, invalid]) {
      expect(r).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    }
    expect(await database.db.select().from(events)).toHaveLength(0);
  });

  it('keeps ticket streams and the policy stream apart in the typed views', async () => {
    const cases = createCaseEventStore(database.db);
    const learning = createLearningEventStore(database.db);
    await cases.append(CASE_A, 0, [noteEvent(CASE_A, 1)]);
    await learning.append(POLICY_STREAM_ID, 0, [learningEvent(1)]);
    expect(await cases.streamIds()).toEqual([CASE_A]);
    expect(await learning.streamIds()).toEqual([POLICY_STREAM_ID]);
    expect(await cases.load(POLICY_STREAM_ID)).toEqual([]);
    expect(await cases.append(POLICY_STREAM_ID, 1, [])).toMatchObject({ ok: false });
    expect(await learning.load(POLICY_STREAM_ID)).toEqual([learningEvent(1)]);

    const all = createDomainEventStore(database.db);
    expect([...(await all.streamIds())].sort()).toEqual([CASE_A, POLICY_STREAM_ID].sort());
    const positioned = await all.readAll();
    expect(positioned.map((p) => p.position)).toEqual([1, 2]);
    expect((await all.readAll({ afterPosition: 1 })).map((p) => p.event.seq)).toEqual([1]);
  });

  it('loadAll returns what streamIds() + load() return, in one query, view-filtered', async () => {
    const cases = createCaseEventStore(database.db);
    await cases.append(CASE_B, 0, notes(CASE_B, 1, 2));
    await cases.append(CASE_A, 0, notes(CASE_A, 1, 1));
    await createLearningEventStore(database.db).append(POLICY_STREAM_ID, 0, [learningEvent(1)]);
    await cases.append(CASE_B, 2, notes(CASE_B, 3, 1));
    await cases.append(CASE_A, 1, notes(CASE_A, 2, 2));
    const expected = new Map<string, unknown>();
    for (const id of await cases.streamIds()) expected.set(id, await cases.load(id));
    const all = await cases.loadAll();
    expect([...all.keys()]).toEqual([...expected.keys()]);
    expect(all).toEqual(expected);
    expect(all.has(POLICY_STREAM_ID)).toBe(false);
  });

  it('notifies subscribers after commit with ids only (no payload)', async () => {
    const seen: AppendedEvent[] = [];
    const store = createCaseEventStore(database.db, { onAppended: (es) => seen.push(...es) });
    await store.append(CASE_A, 0, notes(CASE_A, 1, 2));
    await store.append(CASE_A, 0, notes(CASE_A, 1, 1)); // conflict: no notification
    expect(seen).toEqual([
      expect.objectContaining({ streamId: CASE_A, seq: 1, type: 'InternalNoteAdded' }),
      expect.objectContaining({ streamId: CASE_A, seq: 2 }),
    ]);
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(
      ['occurredAt', 'position', 'seq', 'streamId', 'type'].sort(),
    );
  });
});
