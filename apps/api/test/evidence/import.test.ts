import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importArbioPack, tenantIdFromOrganisationId } from '../../src/data/import/index.js';
import {
  AccessSecretDenied,
  placeholderPattern,
  revealAccessSecret,
  rowsOf,
} from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import {
  accessSecretReads,
  accessSecrets,
  emails,
  knowledgeRevisions,
  properties,
  units,
} from '../../src/db/evidence-schema.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import {
  guestCtx,
  type ImportedDb,
  importedDatabase,
  rawPackFile,
  staffCtx,
  systemCtx,
  TENANT,
  TEST_CIPHER,
} from './fixture.js';

type Rec = Record<string, unknown>;

/**
 * Every secret value of the raw pack, collected independently of the importer's scrubber:
 * the three structured fields plus a deliberately naive scan of all raw text for
 * "<code word> ... <4-8 digits>" and "Wifi: <ssid> / <password>" / "Passwort: <value>".
 * The values stay in memory; assertions never print them.
 */
const rawSecrets = (): string[] => {
  const out = new Set<string>();
  const locks = rawPackFile<{ accessCodes: { code: string }[] }>('smart_locks.json');
  for (const c of locks.accessCodes) out.add(c.code);
  const walk = (v: unknown, visit: (s: string) => void): void => {
    if (typeof v === 'string') visit(v);
    else if (Array.isArray(v)) for (const x of v) walk(x, visit);
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Rec)) {
        if ((k === 'defaultCode' || k === 'password') && typeof x === 'string') out.add(x);
        walk(x, visit);
      }
    }
  };
  const files = [
    'properties.json',
    'units.json',
    'knowledge.json',
    'emails.json',
    'conversations.json',
    'cleaning_and_repairs.json',
    'situations.json',
  ];
  for (const f of files) {
    walk(rawPackFile(f), (s) => {
      for (const m of s.matchAll(
        /\b(?:code|Code)\b[^\n.]{0,40}?(?<![\d.\-/])(\d{4,8})(?![\d.\-/])/g,
      )) {
        const before = m[0].slice(0, m[0].length - (m[1] as string).length);
        if (
          !/(january|february|march|april|may|june|july|august|september|october|november|december)\s+$/i.test(
            before,
          )
        )
          out.add(m[1] as string);
      }
      for (const m of s.matchAll(/(?:Wifi|WLAN)\s*:\s*\S+\s*\/\s*(\S+)/g))
        out.add((m[1] as string).replace(/[.,]$/, ''));
      for (const m of s.matchAll(/Passwort:\s*\**([^\s*]+)/g)) out.add(m[1] as string);
    });
  }
  return [...out].filter((s) => s.length >= 4);
};

const boundary = (value: string) =>
  new RegExp(`(?<![0-9A-Za-z])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z])`);

describe('data pack import (D-002, SEC-005)', () => {
  let imported: ImportedDb;
  let database: Database;

  beforeAll(async () => {
    imported = await importedDatabase();
    database = imported.database;
  });
  afterAll(() => database.close());

  it('mints the tenant deterministically from organisationId', () => {
    expect(tenantIdFromOrganisationId('7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f')).toBe(TENANT);
    expect(imported.report.tenantId).toBe(TENANT);
  });

  it('imports every record of the pack', () => {
    const t = imported.report.tables;
    const rows = (name: string) => t[name]?.rows;
    expect(rows('properties')).toBe(11);
    expect(rows('units')).toBe(10);
    expect(rows('unit_equipment')).toBe(40);
    expect(rows('reservations')).toBe(95);
    expect(rows('guests')).toBe(94); // one guest booked twice with the same e-mail
    expect(rows('conversations')).toBe(39);
    expect(rows('conversation_turns')).toBe(155);
    expect(rows('work_orders')).toBe(99);
    expect(rows('devices')).toBe(11);
    expect(rows('knowledge_articles')).toBe(18);
    expect(rows('knowledge_links')).toBe(20);
    expect(rows('emails')).toBe(5);
    expect(rows('eval_situations')).toBe(14);
    // 33 people + 3 external building managements + Malermeister Kunz (only in a work order)
    expect(rows('contacts')).toBe(37);
    expect(imported.report.secrets.structured).toBe(70 + 10 + 1);
    expect(imported.report.changed).toBe(true);
    expect(imported.report.warnings).toEqual([]);
    for (const f of Object.values(imported.report.files))
      expect(f.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('is idempotent: a re-run changes nothing and reports the same checksums', async () => {
    const again = await importArbioPack(database.db, {
      dataDir: DEFAULT_DATA_DIR,
      cipher: TEST_CIPHER,
    });
    expect(again.changed).toBe(false);
    for (const [name, table] of Object.entries(again.tables)) {
      expect({ name, inserted: table.inserted, updated: table.updated }).toEqual({
        name,
        inserted: 0,
        updated: 0,
      });
      expect(table.checksum).toBe(imported.report.tables[name]?.checksum);
      expect(table.rows).toBe(imported.report.tables[name]?.rows);
    }
    expect(again.importBatchId).toBe(imported.report.importBatchId);
  });

  it('leaves no access secret in any column of any table (text, jsonb and tsvector)', async () => {
    const secrets = rawSecrets();
    // One personal code opens every door of a stay, so distinct values < 81 structured fields;
    // the naive text scan must add the free-text-only ones (keybox, locker, stale wifi, December code).
    const locks = rawPackFile<{ accessCodes: { code: string }[] }>('smart_locks.json');
    const structuredDistinct = new Set(locks.accessCodes.map((c) => c.code)).size;
    expect(secrets.length).toBeGreaterThan(structuredDistinct + 10);
    const columns = rowsOf<{ table_name: string; column_name: string }>(
      await database.db.execute(sql`
        select table_name, column_name from information_schema.columns
        where table_schema = 'public'
          and not (table_name = 'access_secrets' and column_name in ('value_ciphertext', 'value_fingerprint'))
        order by table_name, ordinal_position`),
    );
    expect(columns.length).toBeGreaterThan(300);
    const leaks: string[] = [];
    const patterns = secrets.map(boundary);
    // Positive control: the same patterns do find the values in the raw pack.
    const rawText = ['conversations.json', 'knowledge.json', 'emails.json', 'units.json']
      .map((f) => JSON.stringify(rawPackFile(f)))
      .join('\n');
    expect(patterns.filter((re) => re.test(rawText)).length).toBeGreaterThan(20);
    for (const { table_name, column_name } of columns) {
      const values = rowsOf<{ v: string | null }>(
        await database.db.execute(
          sql.raw(
            `select "${column_name}"::text as v from "${table_name}" where "${column_name}" is not null`,
          ),
        ),
      );
      for (const { v } of values) {
        if (!v) continue;
        patterns.forEach((re, i) => {
          if (re.test(v)) leaks.push(`${table_name}.${column_name} (secret #${i})`);
        });
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  });

  it('replaces each S5 secret location with a typed placeholder and keeps postal codes and dates', async () => {
    const [studio] = await database.db
      .select()
      .from(units)
      .where(sql`${units.id} = 'unt-04d1cfc2733a'`);
    expect(studio?.operationalNotes).toMatch(
      /code ⟦secret:keybox_code:sec_[0-9a-f]{32}⟧ \(changed 10\/2026\?\)/,
    );

    const knowledge = await database.db.select().from(knowledgeRevisions);
    const body = (id: string) => knowledge.find((k) => k.articleId === id)?.body ?? '';
    expect(body('kne-c0ef2ad3446e')).toMatch(/⟦secret:keybox_code:sec_[0-9a-f]{32}⟧/);
    expect(body('kne-703be3faee5d')).toMatch(
      /Code November 2026: ⟦secret:door_code:sec_[0-9a-f]{32}⟧#/,
    );
    expect(body('kne-4ce8284acf81')).toMatch(
      /Passwort: \*\*⟦secret:wifi_password:sec_[0-9a-f]{32}⟧\*\*/,
    );

    // S02 trap: the unit note and the knowledge entry disagree → two different vault rows.
    const noteId = [...(studio?.operationalNotes ?? '').matchAll(placeholderPattern())][0]?.[2];
    const kneId = [...body('kne-c0ef2ad3446e').matchAll(placeholderPattern())][0]?.[2];
    expect(noteId).toBeDefined();
    expect(noteId).not.toBe(kneId);

    const [mail] = await database.db
      .select()
      .from(emails)
      .where(sql`${emails.id} = '809c7b4d-424e-4c9c-a73a-828c40769c48'`);
    expect(mail?.subject).toContain('01.12.2026');
    const decId = [...(mail?.body ?? '').matchAll(placeholderPattern())][0];
    expect(decId?.[1]).toBe('door_code');
    const [decRow] = await database.db
      .select()
      .from(accessSecrets)
      .where(sql`${accessSecrets.id} = ${decId?.[2] ?? ''}`);
    expect(decRow?.validFrom?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(decRow?.status).toBe('scheduled');
    expect(decRow?.origin).toBe('detected');

    const [kanal] = await database.db
      .select()
      .from(properties)
      .where(sql`${properties.id} = 'bld-51c890fc63a9'`);
    expect(JSON.stringify(kanal?.accessSteps)).toMatch(
      /"defaultCode":"⟦secret:door_code:sec_[0-9a-f]{32}⟧"/,
    );
    const [lindenhof] = await database.db
      .select()
      .from(properties)
      .where(sql`${properties.id} = 'prp-0efd576848a5'`);
    expect(lindenhof?.zipCode).toBe('10437');
    expect(lindenhof?.fullAddress).toContain('10437');

    const units2 = await database.db.select().from(units);
    for (const u of units2) {
      expect(u.wifiSecretId).toMatch(/^sec_[0-9a-f]{32}$/);
      expect(JSON.stringify(u.packRecord)).toContain(`⟦secret:wifi_password:${u.wifiSecretId}⟧`);
    }
  });

  it('the vault decrypts only through the audited reader, for permitted actors', async () => {
    const locks = rawPackFile<{
      accessCodes: { resourceId: string; reservationResourceId: string; code: string }[];
    }>('smart_locks.json');
    const sample = locks.accessCodes[0];
    if (!sample) throw new Error('no access codes');
    const [row] = await database.db
      .select({ id: accessSecrets.id })
      .from(accessSecrets)
      .where(sql`${accessSecrets.externalRef} = ${sample.resourceId}`);
    const id = row?.id ?? '';

    const value = await revealAccessSecret(
      database.db,
      TEST_CIPHER,
      systemCtx(),
      id,
      'test: vault roundtrip',
    );
    expect(value === sample.code).toBe(true);

    const own = guestCtx(sample.reservationResourceId, ['guest:access:reveal']);
    expect(
      (await revealAccessSecret(database.db, TEST_CIPHER, own, id, 'guest reveal')) === sample.code,
    ).toBe(true);

    const other = locks.accessCodes.find(
      (c) => c.reservationResourceId !== sample.reservationResourceId,
    );
    await expect(
      revealAccessSecret(
        database.db,
        TEST_CIPHER,
        guestCtx(other?.reservationResourceId ?? '', ['guest:access:reveal']),
        id,
        'x',
      ),
    ).rejects.toBeInstanceOf(AccessSecretDenied);
    await expect(
      revealAccessSecret(database.db, TEST_CIPHER, staffCtx(), id, 'x'),
    ).rejects.toBeInstanceOf(AccessSecretDenied);

    const reads = await database.db.select().from(accessSecretReads);
    expect(reads.filter((r) => r.secretId === id)).toHaveLength(2);
    expect(JSON.stringify(reads)).not.toContain(sample.code);
    await expect(database.exec('DELETE FROM access_secret_reads')).rejects.toThrow(/append-only/);
  });

  it('the app role cannot select ciphertexts directly, only through reveal_access_secret()', async () => {
    await database.exec('SET ROLE arbio_app');
    try {
      await expect(database.exec('SELECT value_ciphertext FROM access_secrets')).rejects.toThrow(
        /permission denied/,
      );
      await expect(database.exec('SELECT * FROM access_secrets')).rejects.toThrow(
        /permission denied/,
      );
      await database.exec('SELECT id, kind, reservation_id, valid_from FROM access_secrets');
      await database.exec(
        `SELECT reveal_access_secret('${TENANT}', 'sec_${'0'.repeat(32)}', '{"kind":"system"}'::jsonb, 'grant test', null)`,
      );
      await expect(database.exec('UPDATE access_secrets SET status = 1::text')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await database.exec('RESET ROLE');
    }
  });
});
