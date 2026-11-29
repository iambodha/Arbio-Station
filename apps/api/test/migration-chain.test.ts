import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from '../src/db/client.js';

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}
const journal = JSON.parse(
  readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
) as Journal;
const snapshot = (idx: number) =>
  JSON.parse(
    readFileSync(
      join(MIGRATIONS_FOLDER, 'meta', `${String(idx).padStart(4, '0')}_snapshot.json`),
      'utf8',
    ),
  ) as { id: string; prevId: string };

const tables = async (client: PGlite) =>
  (
    await client.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    )
  ).rows.map((r) => r.table_name);

const tmp = mkdtempSync(join(tmpdir(), 'arbio-migrations-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('Drizzle migration chain (W3a cases + W1 evidence + live routes + W3b execution)', () => {
  it('is one ordered chain: files, journal idx/when and snapshot prevIds agree', () => {
    const files = readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith('.sql'));
    expect(files).toEqual(journal.entries.map((e) => `${e.tag}.sql`));
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
    for (let i = 1; i < journal.entries.length; i += 1) {
      expect(journal.entries[i]?.when).toBeGreaterThan(journal.entries[i - 1]?.when ?? 0);
      expect(snapshot(i).prevId).toBe(snapshot(i - 1).id);
    }
    expect(journal.entries.slice(4).map((e) => e.tag)).toEqual([
      '0004_cases',
      '0005_evidence_layer',
      '0006_evidence_grants_and_vault',
      '0007_evidence_tenant_fks',
      '0008_evidence_scope_refs',
      '0009_access_secret_writer',
      '0010_case_tenant_fks',
      '0011_agent_runs',
      '0012_staff_tenant',
      '0013_idempotency_keys',
      '0014_execution',
      '0015_execution_review',
      '0016_conversations',
      '0017_guest_portal',
    ]);
  });

  it('upgrades a database that already ran main up to 0004_cases', async () => {
    // The chain as main had it before the evidence layer: 0000-0004 only.
    const old = join(tmp, 'main');
    cpSync(MIGRATIONS_FOLDER, old, { recursive: true });
    const upTo4 = { ...journal, entries: journal.entries.slice(0, 5) };
    writeFileSync(join(old, 'meta', '_journal.json'), JSON.stringify(upTo4));
    const client = new PGlite();
    try {
      const db = drizzle({ client });
      await migrate(db, { migrationsFolder: old });
      expect(await tables(client)).toContain('case_snapshots');
      expect(await tables(client)).not.toContain('tenants');
      // Rows written by W3a before any tenant existed survive the tenant FK (NOT VALID).
      await client.exec(`insert into case_snapshots (tenant_id, case_id, version, snapshot, state,
          team, category, agent_mode, priority, sla_risk, created_at, updated_at)
        values ('ten_legacy0001', 'cas_legacy0001', 1, '{}'::jsonb, 'new', 'ops', 'other',
          'assist', 2, 'on_track', '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')`);

      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      expect(await tables(client)).toEqual(
        expect.arrayContaining(['tenants', 'reservations', 'evidence', 'access_secrets']),
      );
      const applied = await client.query<{ n: number }>(
        'select count(*)::int as n from drizzle.__drizzle_migrations',
      );
      expect(applied.rows[0]?.n).toBe(journal.entries.length);
      // New rows are checked: a case for an unknown tenant is refused.
      await expect(
        client.exec(`insert into case_snapshots (tenant_id, case_id, version, snapshot, state,
            team, category, agent_mode, priority, sla_risk, created_at, updated_at)
          values ('ten_unknown001', 'cas_unknown001', 1, '{}'::jsonb, 'new', 'ops', 'other',
            'assist', 2, 'on_track', '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')`),
      ).rejects.toThrow(/case_snapshots_tenant_fk/);
    } finally {
      await client.close();
    }
  });

  it('upgrades main through 0010 and backfills existing staff without discarding W1 tables', async () => {
    const old = join(tmp, 'main-0010');
    cpSync(MIGRATIONS_FOLDER, old, { recursive: true });
    writeFileSync(
      join(old, 'meta', '_journal.json'),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, 11) }),
    );
    const client = new PGlite();
    try {
      const db = drizzle({ client });
      await migrate(db, { migrationsFolder: old });
      await client.exec(`insert into auth_user (id, name, email, staff_id)
        values ('legacy-staff', 'Legacy staff', 'legacy@example.test', 'legacy.staff')`);
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      const staff = await client.query<{ tenant_id: string }>(
        "select tenant_id from auth_user where id = 'legacy-staff'",
      );
      expect(staff.rows[0]?.tenant_id).toBe('ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f');
      expect(await tables(client)).toEqual(
        expect.arrayContaining(['evidence', 'access_secrets', 'agent_runs', 'idempotency_keys']),
      );
    } finally {
      await client.close();
    }
  });

  it('the production migrate entry point applies the whole chain to a fresh database, idempotently', async () => {
    const { createDatabase } = await import('../src/db/client.js');
    const dir = join(tmp, 'fresh');
    for (let run = 0; run < 2; run += 1) {
      const database = createDatabase({ pgliteDir: dir });
      try {
        await database.migrate();
      } finally {
        await database.close();
      }
    }
    const client = new PGlite(dir);
    try {
      const applied = await client.query<{ n: number }>(
        'select count(*)::int as n from drizzle.__drizzle_migrations',
      );
      expect(applied.rows[0]?.n).toBe(journal.entries.length);
      expect(await tables(client)).toEqual(
        expect.arrayContaining([
          'tenants',
          'evidence',
          'agent_runs',
          'agent_run_steps',
          'agent_run_frames',
          'agent_copilot_turns',
          'idempotency_keys',
          'jobs',
          'adapter_effects',
          'execution_intake',
          'intake_signatures',
          'intake_rate_limits',
          'case_actions',
          'detector_conditions',
          'conversation_sessions',
          'conversation_turn_receipts',
          'conversation_events',
          'conversation_cases',
          'conversation_deliveries',
          'guest_requests',
          'guest_notification_reads',
        ]),
      );
    } finally {
      await client.close();
    }
  });
});
