import type { Resolution } from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContextService } from '../../src/context/index.js';
import { candidateTokens } from '../../src/data/import/index.js';
import { revealAccessSecret, rowsOf } from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import { accessSecrets, sources } from '../../src/db/evidence-schema.js';
import { createHistoryService, type HistoryService } from '../../src/history/index.js';
import {
  importedDatabase,
  rawPackFile,
  SNAPSHOT,
  staffCtx,
  systemCtx,
  TENANT,
  TEST_CIPHER,
} from './fixture.js';

/**
 * R-W1 major 1 (SEC-005): live history writes run the importer's scrub + vault pipeline. Canary
 * values: a NEW door code and a NEW password (found by context), plus an access code and a wifi
 * password that already sit in the tenant's vault (found by fingerprint, even without context).
 * Values stay in memory; assertions only report booleans and locations.
 */
const boundary = (value: string) =>
  new RegExp(`(?<![0-9A-Za-z])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z])`);

const NEW_DOOR_CODE = '90817263';
const CANARY_WIFI_VALUE = ['Zebrafink', '2026x'].join('');
const NEW_KEYBOX_CODE = '61529';

const firstPassword = (): string => {
  let found = '';
  const walk = (v: unknown): void => {
    if (found || !v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'password' && typeof x === 'string' && x.length >= 4) found = x;
      else walk(x);
    }
  };
  walk(rawPackFile('units.json'));
  return found;
};

/** Every column of every public table except the vault's ciphertext / fingerprint. */
const scanAllColumns = async (database: Database, needles: readonly string[]) => {
  const columns = rowsOf<{ table_name: string; column_name: string }>(
    await database.db.execute(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public'
        and not (table_name = 'access_secrets' and column_name in ('value_ciphertext', 'value_fingerprint'))
      order by table_name, ordinal_position`),
  );
  const patterns = needles.map(boundary);
  const hits: string[] = [];
  for (const { table_name, column_name } of columns) {
    const values = rowsOf<{ v: string | null }>(
      await database.db.execute(
        sql`select ${sql.identifier(column_name)}::text as v from ${sql.identifier(table_name)} where ${sql.identifier(column_name)} is not null`,
      ),
    );
    for (const { v } of values) {
      if (!v) continue;
      patterns.forEach((re, i) => {
        if (re.test(v)) hits.push(`${table_name}.${column_name} (needle #${i})`);
      });
    }
  }
  return [...new Set(hits)];
};

describe('history writes scrub and vault secrets like the importer (SEC-005)', () => {
  let database: Database;
  let history: HistoryService;
  let knownCode: string;
  let knownWifi: string;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    history = createHistoryService({
      db: database.db,
      cipher: TEST_CIPHER,
      now: () => SNAPSHOT,
      newFeedbackId: () => 'fbk_canary00000001',
    });
    knownCode =
      rawPackFile<{ accessCodes: { code: string }[] }>('smart_locks.json').accessCodes[0]?.code ??
      '';
    knownWifi = firstPassword();
    expect(knownCode.length).toBeGreaterThanOrEqual(4);
    expect(knownWifi.length).toBeGreaterThanOrEqual(4);
  });
  afterAll(() => database.close());

  it('candidate tokens cover bare values, punctuation and digit runs, never placeholders', () => {
    const t = candidateTokens(
      `said 482913, works. (Kanal-77!) ⟦secret:door_code:sec_${'a'.repeat(32)}⟧ PIN:5521#`,
    );
    expect(t).toContain('482913');
    expect(t).toContain('Kanal-77');
    expect(t).toContain('5521');
    expect(t.some((x) => x.includes('sec_'))).toBe(false);
  });

  it('recordFeedback and recordResolution leave no canary value in any row, source, evidence or FTS vector', async () => {
    const needles = [NEW_DOOR_CODE, CANARY_WIFI_VALUE, NEW_KEYBOX_CODE, knownCode, knownWifi];
    const fb = await history.recordFeedback(staffCtx(), {
      caseId: 'cas_canary00000001',
      target: { kind: 'run', id: 'run_canary00000001' },
      category: 'wrong_action',
      originalRecommendation: `Send the guest the wifi ${knownWifi}`,
      correction: `quokkamarker: the front door code is ${NEW_DOOR_CODE}, tell the guest`,
      rationale: `Guest said ${knownCode} works too. Passwort: ${CANARY_WIFI_VALUE}`,
    });
    const returned = JSON.stringify(fb);
    expect(needles.map((n) => boundary(n).test(returned))).toEqual(needles.map(() => false));
    expect(fb.correction).toMatch(/door code is ⟦secret:door_code:sec_[0-9a-f]{32}⟧, tell/);

    const resolution: Resolution = {
      id: 'res_canary00000001' as Resolution['id'],
      tenantId: TENANT as Resolution['tenantId'],
      caseId: 'cas_canary00000001' as Resolution['caseId'],
      problemId: 'prb_canary00000001' as Resolution['problemId'],
      verdict: 'resolved',
      method: 'guest_confirmation',
      verifierId: 'access',
      summary: `quokkaresolution: keybox code ${NEW_KEYBOX_CODE} set; ${knownCode} still opens`,
      evidenceIds: [],
      actionIds: [],
      verifiedBy: { kind: 'guest', id: 'guest', displayName: null },
      verifiedAt: '2026-11-28T10:00:00.000Z',
      cost: null,
      timeToResolveMinutes: 20,
    };
    const hit = await history.recordResolution(staffCtx(), {
      resolution,
      signature: {
        category: 'access',
        objectLabel: 'keybox',
        symptom: `keybox code ${NEW_KEYBOX_CODE} rejected`,
      },
      scope: { unitId: 'unt-04d1cfc2733a', reservationId: 'rsv-198d6c3f0eda' },
      attemptedActions: [`Read out wifi ${knownWifi}`, 'Keybox reset'],
    });
    expect(needles.map((n) => boundary(n).test(JSON.stringify(hit)))).toEqual(
      needles.map(() => false),
    );

    // One scan of every column; the two markers are the positive control (the same scan does
    // find the recorded rows in operational tables, sources, evidence and tsvectors).
    const found = await scanAllColumns(database, [...needles, 'quokkamarker', 'quokkaresolution']);
    const markerHits = found.filter((h) => /needle #(5|6)\)$/.test(h));
    expect(found.filter((h) => !markerHits.includes(h))).toEqual([]);
    for (const column of [
      'feedback.correction',
      'feedback.search_vector',
      'sources.content',
      'evidence.excerpt',
      'evidence.search_vector',
      'historical_resolutions.summary',
    ])
      expect(markerHits.some((h) => h.startsWith(`${column} `))).toBe(true);

    // Retrieval hands out placeholders only.
    const context = createContextService({ db: database.db, now: () => SNAPSHOT });
    const hits = await context.retrieve(staffCtx(), { text: 'quokkamarker quokkaresolution' });
    const text = hits.map((h) => `${h.item.title}\n${h.item.excerpt}`).join('\n');
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(needles.map((n) => boundary(n).test(text))).toEqual(needles.map(() => false));
    expect(text).toMatch(/⟦secret:door_code:sec_[0-9a-f]{32}⟧/);

    // Sources declare their redactions.
    const [src] = await database.db
      .select({ redactions: sources.redactions })
      .from(sources)
      .where(sql`${sources.recordTable} = 'feedback' and ${sources.recordId} = ${fb.id}`);
    expect(src?.redactions.length).toBeGreaterThanOrEqual(2);
  });

  it('new values are vaulted (audited reveal round-trips), known ones gain occurrence locations', async () => {
    const vault = await database.db
      .select({
        id: accessSecrets.id,
        kind: accessSecrets.kind,
        origin: accessSecrets.origin,
        reservationId: accessSecrets.reservationId,
        occurrences: accessSecrets.occurrences,
      })
      .from(accessSecrets)
      .where(sql`${accessSecrets.tenantId} = ${TENANT}`);
    const at = (table: string, recordId: string) =>
      vault.filter((v) => v.occurrences.some((o) => o.table === table && o.recordId === recordId));

    const fbSecrets = at('feedback', 'fbk_canary00000001');
    const resSecrets = at('historical_resolutions', 'res_canary00000001');
    expect(fbSecrets.map((v) => v.kind).sort()).toEqual(
      ['access_code', 'door_code', 'wifi_password', 'wifi_password'].sort(),
    );
    expect(resSecrets.some((v) => v.kind === 'keybox_code' && v.origin === 'detected')).toBe(true);
    expect(resSecrets.find((v) => v.kind === 'keybox_code')?.reservationId).toBe(
      'rsv-198d6c3f0eda',
    );

    const values = new Set<string>();
    for (const v of [...fbSecrets, ...resSecrets]) {
      const value = await revealAccessSecret(database.db, TEST_CIPHER, systemCtx(), v.id, 'test');
      if (value) values.add(value);
    }
    const expected = [NEW_DOOR_CODE, CANARY_WIFI_VALUE, NEW_KEYBOX_CODE, knownCode, knownWifi];
    expect(expected.map((e) => values.has(e))).toEqual(expected.map(() => true));
    // Known values reuse their existing (structured) vault rows instead of a duplicate.
    expect(fbSecrets.filter((v) => v.origin === 'structured').length).toBe(2);
  });

  it('the app role writes vault rows only through record_access_secret()', async () => {
    await database.exec('SET ROLE arbio_app');
    try {
      await expect(
        database.exec(
          `insert into access_secrets (tenant_id, source_lineage, id, kind, origin, status, value_ciphertext, value_fingerprint)
           values ('${TENANT}', '{}'::jsonb, 'sec_${'1'.repeat(32)}', 'door_code', 'detected', 'unknown', 'v1.x', 'x')`,
        ),
      ).rejects.toThrow(/permission denied/);
      const fb = await createHistoryService({
        db: database.db,
        cipher: TEST_CIPHER,
        now: () => SNAPSHOT,
        newFeedbackId: () => 'fbk_canary00000002',
      }).recordFeedback(staffCtx(), {
        target: { kind: 'run', id: 'run_canary00000002' },
        category: 'other',
        correction: 'the gate code is 55002211 since today',
        rationale: 'guest call',
      });
      expect(fb.correction).toMatch(/⟦secret:door_code:sec_[0-9a-f]{32}⟧/);
    } finally {
      await database.exec('RESET ROLE');
    }
    const [row] = rowsOf<{ n: number }>(
      await database.db.execute(
        sql`select count(*)::int as n from access_secrets where occurrences @> ${JSON.stringify([{ table: 'feedback', recordId: 'fbk_canary00000002' }])}::jsonb`,
      ),
    );
    expect(row?.n).toBe(1);
  });
});
