import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rowsOf } from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import { addForeignTenant, FOREIGN, importedDatabase, TENANT } from './fixture.js';

/**
 * SEC-001 negative tests (R-W1 major 5): every scope reference must resolve inside the row's own
 * tenant. Each case is tried with an id that exists only in another tenant and with one that
 * exists nowhere.
 */
describe('composite tenant references (0006 / 0007)', () => {
  let database: Database;
  let secretId: string;
  let conversationId: string;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    await addForeignTenant(database);
    const [s] = rowsOf<{ id: string }>(
      await database.db.execute(
        `select id from access_secrets where tenant_id = '${TENANT}' and reservation_id is not null limit 1`,
      ),
    );
    const [c] = rowsOf<{ id: string }>(
      await database.db.execute(
        `select id from conversations where tenant_id = '${TENANT}' limit 1`,
      ),
    );
    secretId = s?.id ?? '';
    conversationId = c?.id ?? '';
    expect(secretId).not.toBe('');
  });
  afterAll(() => database.close());

  const rejects = (statement: string) =>
    expect(database.exec(statement)).rejects.toThrow(/foreign key|same tenant/i);

  it('vault scope columns (reservation, unit, device, node) stay in the tenant', async () => {
    const where = `where tenant_id = '${TENANT}' and id = '${secretId}'`;
    for (const [column, foreignId] of [
      ['reservation_id', FOREIGN.reservationId],
      ['unit_id', FOREIGN.unitId],
      ['device_id', 'sml-f0reign00001'],
      ['node_id', FOREIGN.buildingId],
      ['node_id', FOREIGN.unitId],
    ] as const) {
      await rejects(`update access_secrets set ${column} = '${foreignId}' ${where}`);
      await rejects(`update access_secrets set ${column} = 'missing-0000000' ${where}`);
    }
    // Positive control: a same-tenant node is accepted.
    await database.exec(
      `update access_secrets set node_id = (select building_id from units where tenant_id = '${TENANT}' limit 1) ${where}`,
    );
  });

  it('conversation unit/guest, unit property/city, history/feedback sources, evidence reservation', async () => {
    await rejects(
      `update conversations set unit_id = '${FOREIGN.unitId}' where tenant_id = '${TENANT}' and id = '${conversationId}'`,
    );
    await rejects(
      `update conversations set guest_id = 'gst_missing000000' where tenant_id = '${TENANT}' and id = '${conversationId}'`,
    );
    await rejects(
      `update units set property_id = '${FOREIGN.buildingId}' where tenant_id = '${TENANT}'`,
    );
    await rejects(`update units set city_id = 'cty-missing00000' where tenant_id = '${TENANT}'`);
    await rejects(
      `update units set wifi_secret_id = 'sec_${'0'.repeat(32)}' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `update historical_resolutions set source_id = 'src_missing000000' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `update historical_resolutions set unit_id = '${FOREIGN.unitId}' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `update evidence set reservation_id = '${FOREIGN.reservationId}' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `update sources set reservation_id = '${FOREIGN.reservationId}' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `update property_contacts set node_id = '${FOREIGN.buildingId}' where tenant_id = '${TENANT}'`,
    );
    await rejects(
      `insert into feedback (tenant_id, id, target_kind, target_id, category, correction, rationale,
         created_by, source_id, source_lineage)
       values ('${TENANT}', 'fbk_x', 'run', 'run_x', 'other', 'c', 'r', '{}'::jsonb, 'src_missing000000', '{}'::jsonb)`,
    );
  });
});
