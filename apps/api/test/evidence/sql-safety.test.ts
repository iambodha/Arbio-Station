import { join, resolve } from 'node:path';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { PACK_FILE_NAMES, PackPathError, packFilePath } from '../../src/data/import/index.js';
import { conversationTurns, sources } from '../../src/db/evidence-schema.js';

const dialect = new PgDialect();

describe('SQL and path safety (Aikido gate)', () => {
  it('schema CHECKs and generated tsvectors render as fixed SQL with no parameters', () => {
    const check = getTableConfig(sources).checks.find((c) => c.name === 'sources_visibility_check');
    const q = dialect.sqlToQuery(check?.value ?? (undefined as never));
    expect(q.sql).toBe(`"visibility" in ('guest', 'staff', 'restricted')`);
    expect(q.params).toEqual([]);

    const generated = conversationTurns.searchVector.generated?.as;
    const g = dialect.sqlToQuery(generated as never);
    expect(g.params).toEqual([]);
    expect(g.sql).toContain(
      `setweight(to_tsvector('simple'::regconfig, coalesce("text_original", '')), 'B')`,
    );
    expect(g.sql.split(' || ')).toHaveLength(9);
  });

  it('pack file paths stay inside the data directory', () => {
    const dir = resolve('some', 'pack');
    for (const name of PACK_FILE_NAMES) expect(packFilePath(dir, name)).toBe(join(dir, name));
    for (const bad of [
      '../secrets.json',
      `..${'/'}..${'/'}etc/passwd`,
      'nested/../../outside.json',
      resolve('elsewhere', 'x.json'),
      '',
      '.',
    ]) {
      expect(() => packFilePath(dir, bad)).toThrow(PackPathError);
    }
  });
});
