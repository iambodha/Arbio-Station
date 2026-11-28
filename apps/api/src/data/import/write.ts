import { getTableColumns, type SQL, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import type { SourceLineage } from '../../db/evidence-schema.js';
import { contentHash, sha256Hex } from './ids.js';
import type { Staged } from './transform.js';

export interface TableReport {
  readonly rows: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  /** sha256 over "<key>=<contentSha256>" lines of all tenant rows, ordered by key (from the DB). */
  readonly checksum: string;
}

export interface WriteContext {
  readonly tenantId: string;
  readonly importBatchId: string;
  readonly snapshotAt: string;
}

const CHUNK = 200;

type AnyRow = Record<string, unknown>;

/**
 * Idempotent upsert of staged rows: insert new, update only rows whose content hash changed,
 * leave identical rows untouched (so a re-run reports 0 inserted / 0 updated). Rows are keyed by
 * `keys` (JS property names of the primary key, tenant first).
 */
export const upsertStaged = async (
  db: Db,
  table: PgTable,
  staged: readonly Staged<AnyRow>[],
  keys: readonly string[],
  ctx: WriteContext,
): Promise<TableReport> => {
  const columns = getTableColumns(table) as Record<string, PgColumn>;
  const keyOf = (row: AnyRow) => keys.map((k) => String(row[k] ?? '')).join('\u0001');
  const seen = new Set<string>();
  const rows: AnyRow[] = [];
  for (const s of staged) {
    const values = { ...s.values, tenantId: ctx.tenantId };
    const key = keyOf(values);
    if (seen.has(key)) continue;
    seen.add(key);
    const lineage: SourceLineage = {
      sourceSystem: 'arbio_data_pack',
      sourceFile: s.file,
      sourceRecordId: s.recordId,
      sourcePath: s.path,
      snapshotAt: ctx.snapshotAt,
      importBatchId: ctx.importBatchId,
      contentSha256: contentHash(s.values).slice('sha256:'.length),
    };
    rows.push({ ...values, sourceLineage: lineage });
  }

  const set: Record<string, SQL> = {};
  for (const [jsKey, col] of Object.entries(columns)) {
    if (keys.includes(jsKey) || jsKey === 'createdAt' || col.generated) continue;
    set[jsKey] = sql`excluded.${sql.identifier(col.name)}`;
  }
  const lineageCol = columns.sourceLineage as PgColumn;
  const target = keys.map((k) => columns[k] as PgColumn);

  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const result = (await db
      .insert(table)
      .values(chunk as never)
      .onConflictDoUpdate({
        target,
        set: set as never,
        setWhere: sql`${lineageCol}->>'contentSha256' is distinct from excluded.source_lineage->>'contentSha256'`,
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` })) as { inserted: boolean }[];
    for (const r of result) {
      if (r.inserted) inserted += 1;
      else updated += 1;
    }
  }

  const tenantCol = columns.tenantId as PgColumn;
  const keyCols = keys.filter((k) => k !== 'tenantId').map((k) => columns[k] as PgColumn);
  const stored = (await db
    .select({
      key: sql<string>`concat_ws('|', ${sql.join(keyCols, sql`, `)})`,
      hash: sql<string>`${lineageCol}->>'contentSha256'`,
    })
    .from(table)
    .where(sql`${tenantCol} = ${ctx.tenantId}`)) as { key: string; hash: string }[];
  // Sorted in JS (code-unit order), so the checksum does not depend on the database collation.
  stored.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    rows: stored.length,
    inserted,
    updated,
    unchanged: rows.length - inserted - updated,
    checksum: `sha256:${sha256Hex(stored.map((r) => `${r.key}=${r.hash}`).join('\n'))}`,
  };
};
