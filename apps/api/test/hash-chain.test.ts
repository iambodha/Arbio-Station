import { POLICY_STREAM_ID } from '@arbio-station/tickets';
import { asc } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../src/db/client.js';
import { events } from '../src/db/schema.js';
import { canonicalJson, chainHash, GENESIS_HASH } from '../src/store/canonical-json.js';
import { chainHead, verifyChain } from '../src/store/hash-chain.js';
import {
  createCaseEventStore,
  createLearningEventStore,
} from '../src/store/postgres-event-store.js';
import { CASE_A, CASE_B, learningEvent, noteEvent, notes } from './helpers/events.js';

describe('canonical JSON', () => {
  it('sorts keys at every level and drops whitespace and undefined members', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: true, y: null }], c: 'x' }, u: undefined })).toBe(
      '{"a":{"c":"x","d":[1,{"y":null,"z":true}]},"b":1}',
    );
  });

  it('rejects values JSON cannot represent faithfully', () => {
    expect(() => canonicalJson({ at: new Date() })).toThrow(TypeError);
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
  });

  it('hash = sha256(prev_hash + canonicalJson(event)), genesis = 64 zeros', () => {
    expect(GENESIS_HASH).toBe('0'.repeat(64));
    // Independent of key order:
    expect(chainHash(GENESIS_HASH, { a: 1, b: 2 })).toBe(chainHash(GENESIS_HASH, { b: 2, a: 1 }));
    // printf '%s%s' 000…000 '{"a":1,"b":[true,null]}' | shasum -a 256
    expect(chainHash(GENESIS_HASH, { b: [true, null], a: 1 })).toBe(
      'ae5b2e2ed09f2fd07c30b680c1e265df914d08797b521666ea811c49078491c6',
    );
  });
});

/** Insider simulation: the owner drops the append-only trigger, then edits rows directly. */
const dropTrigger = (database: Database) =>
  database.exec('DROP TRIGGER events_no_update_delete ON events');

describe('hash chain verification', () => {
  let database: Database;

  beforeEach(async () => {
    database = await createTestDatabase();
    const cases = createCaseEventStore(database.db);
    const learning = createLearningEventStore(database.db);
    await cases.append(CASE_A, 0, notes(CASE_A, 1, 2)); // positions 1, 2
    await cases.append(CASE_B, 0, notes(CASE_B, 1, 1)); // 3
    await learning.append(POLICY_STREAM_ID, 0, [learningEvent(1)]); // 4
    await cases.append(CASE_A, 2, [noteEvent(CASE_A, 3)]); // 5
  });
  afterEach(() => database.close());

  it('verifies an intact chain across streams and reports the head', async () => {
    const res = await verifyChain(database.db, { batchSize: 2 });
    const head = await chainHead(database.db);
    expect(res).toEqual({ ok: true, count: 5, head });
    expect(head?.position).toBe(5);
    expect(await verifyChain(database.db, { expectedHead: head ?? undefined })).toMatchObject({
      ok: true,
    });
  });

  it('verifies an empty chain', async () => {
    const empty = await createTestDatabase();
    expect(await verifyChain(empty.db)).toEqual({ ok: true, count: 0, head: null });
    await empty.close();
  });

  it('detects an edited payload', async () => {
    await dropTrigger(database);
    await database.exec(
      `UPDATE events SET payload = jsonb_set(payload, '{payload,text}', '"edited"') WHERE position = 2`,
    );
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 2,
      reason: 'hash_mismatch',
      count: 1,
    });
  });

  it('detects an edited payload even when the insider recomputes that row’s hash', async () => {
    await dropTrigger(database);
    const forged = { ...noteEvent(CASE_A, 1), payload: { noteId: 'not-1', text: 'forged' } };
    const hash = chainHash(GENESIS_HASH, forged);
    await database.exec(
      `UPDATE events SET payload = '${JSON.stringify(forged)}'::jsonb, hash = '${hash}' WHERE position = 1`,
    );
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 2,
      reason: 'prev_hash_mismatch',
    });
  });

  it('detects a deleted row', async () => {
    await dropTrigger(database);
    await database.exec('DELETE FROM events WHERE position = 3');
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 4,
      reason: 'prev_hash_mismatch',
    });
  });

  it('detects deleting the newest rows only against a recorded head (anchor)', async () => {
    const anchor = await chainHead(database.db);
    await dropTrigger(database);
    await database.exec('DELETE FROM events WHERE position = 5');
    expect(await verifyChain(database.db)).toMatchObject({ ok: true, count: 4 });
    expect(
      await verifyChain(database.db, {
        expectedHead: { position: anchor?.position ?? 0, hash: anchor?.hash ?? '' },
      }),
    ).toMatchObject({ ok: false, reason: 'head_mismatch' });
  });

  it('detects reordered rows', async () => {
    await dropTrigger(database);
    await database.exec(`
      UPDATE events SET position = 100 WHERE position = 2;
      UPDATE events SET position = 2 WHERE position = 3;
      UPDATE events SET position = 3 WHERE position = 100;
    `);
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 2,
      reason: 'prev_hash_mismatch',
    });
  });

  it('detects a forged prev_hash', async () => {
    await dropTrigger(database);
    await database.exec(`UPDATE events SET prev_hash = '${'f'.repeat(64)}' WHERE position = 4`);
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 4,
      reason: 'prev_hash_mismatch',
    });
  });

  it('detects an edited audit column that no longer matches the payload', async () => {
    await dropTrigger(database);
    await database.exec(`UPDATE events SET actor_id = 'someone.else' WHERE position = 3`);
    expect(await verifyChain(database.db)).toMatchObject({
      ok: false,
      brokenAt: 3,
      reason: 'column_mismatch',
      detail: 'columns differ: actor_id',
    });
  });

  it('a full re-chain by an insider passes the chain but fails the anchor', async () => {
    const anchor = await chainHead(database.db);
    await dropTrigger(database);
    // Rewrite row 1 and recompute every hash after it: undetectable without an anchor.
    const rows = await database.db.select().from(events).orderBy(asc(events.position));
    let prev = GENESIS_HASH;
    const statements: string[] = [];
    for (const r of rows) {
      const payload =
        r.position === 1
          ? { ...noteEvent(CASE_A, 1), payload: { noteId: 'not-1', text: 'rewritten' } }
          : r.payload;
      const hash = chainHash(prev, payload);
      statements.push(
        `UPDATE events SET payload = '${JSON.stringify(payload)}'::jsonb, prev_hash = '${prev}', hash = '${hash}' WHERE position = ${r.position};`,
      );
      prev = hash;
    }
    // prev_hash is unique: clear the old values first so the rewrite can proceed.
    await database.exec(
      `ALTER TABLE events DROP CONSTRAINT events_prev_hash_unique; ALTER TABLE events DROP CONSTRAINT events_hash_unique; ${statements.join('\n')}`,
    );
    expect(await verifyChain(database.db)).toMatchObject({ ok: true, count: 5 });
    expect(
      await verifyChain(database.db, {
        expectedHead: { position: anchor?.position ?? 0, hash: anchor?.hash ?? '' },
      }),
    ).toMatchObject({ ok: false, reason: 'head_mismatch' });
  });
});
