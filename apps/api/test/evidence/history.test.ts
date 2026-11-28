import {
  FeedbackSchema,
  HistoricalConversationHitSchema,
  HistoricalResolutionHitSchema,
  type Resolution,
} from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContextService, EvidenceServiceError } from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import { rowsOf } from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import { createHistoryService, type HistoryService } from '../../src/history/index.js';
import { guestCtx, importedDatabase, SNAPSHOT, staffCtx, TENANT, TEST_CIPHER } from './fixture.js';

const src = (table: string, id: string) => sourceIdOf(TENANT, table, id);

/** Row count of every public table (to prove which tables a write touched). */
const tableCounts = async (database: Database): Promise<Record<string, number>> => {
  const tables = rowsOf<{ table_name: string }>(
    await database.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not like '__drizzle%' order by table_name`,
    ),
  );
  const out: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [row] = rowsOf<{ n: number }>(
      await database.db.execute(sql.raw(`select count(*)::int as n from "${table_name}"`)),
    );
    out[table_name] = row?.n ?? 0;
  }
  return out;
};

describe('history service (D-006, D-015, A-022, A-023)', () => {
  let database: Database;
  let history: HistoryService;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    let n = 0;
    history = createHistoryService({
      db: database.db,
      cipher: TEST_CIPHER,
      now: () => SNAPSHOT,
      newFeedbackId: () => `fbk_test${String(++n).padStart(8, '0')}`,
    });
  });
  afterAll(() => database.close());

  it('searchResolutions: the F.28 fix of the same flat comes first, verified', async () => {
    const page = await history.searchResolutions(staffCtx(), {
      q: 'heating does not work, boiler shows F.28',
      unitId: 'unt-a80ad179fd0b',
      at: SNAPSHOT,
    });
    for (const h of page.data) HistoricalResolutionHitSchema.parse(h);
    expect(page.data[0]?.sourceId).toBe(src('historical_resolutions', 'hr-wo-31360996'));
    expect(page.data[0]?.verified).toBe(true);
    expect(page.data[0]?.signature.category).toBe('heating_hot_water');
    expect(page.data[0]?.relevanceReason).toMatch(/same unit/i);

    const internet = await history.searchResolutions(staffCtx(), { category: 'internet' });
    expect(internet.data.map((h) => h.sourceId)).toEqual([
      src('historical_resolutions', 'hr-wo-31906841'),
    ]);

    // A repair that ended "part ordered" is not a verified fix.
    const washer = await history.searchResolutions(staffCtx(), {
      q: 'washing machine does not spin',
    });
    const pending = washer.data.find(
      (h) => h.sourceId === src('historical_resolutions', 'hr-wo-31730940'),
    );
    expect(pending?.outcome).toBe('not_resolved');
    expect(pending?.verified).toBe(false);
  });

  it('searchConversations: finds the earlier bed-bug warning sign and a stay’s own thread', async () => {
    const page = await history.searchConversations(staffCtx(), {
      q: 'itchy sheets red spots on my arm',
    });
    for (const h of page.data) HistoricalConversationHitSchema.parse(h);
    expect(page.data.slice(0, 3).map((h) => h.sourceId)).toContain(
      src('conversations', 'd112cbed-f1c4-460a-a17c-493287f9fd9a'),
    );
    const own = await history.searchConversations(staffCtx(), {
      reservationId: 'rsv-198d6c3f0eda',
    });
    expect(own.data.map((h) => h.sourceId)).toEqual([
      src('conversations', 'd587d360-6b38-477e-abde-294f2156ba58'),
    ]);
    expect(own.data[0]?.excerpt).not.toMatch(/\b\d{6}\b/);
  });

  it('is staff-only', async () => {
    await expect(
      history.searchResolutions(guestCtx('rsv-198d6c3f0eda'), { q: 'heating' }),
    ).rejects.toBeInstanceOf(EvidenceServiceError);
    await expect(
      history.searchConversations({ ...staffCtx(), scopes: [] }, { q: 'heating' }),
    ).rejects.toMatchObject({ type: 'insufficient_scope' });
  });

  it('recordResolution stores a verified outcome once and makes it retrievable experience', async () => {
    const resolution: Resolution = {
      id: 'res_test0001abcd' as Resolution['id'],
      tenantId: TENANT as Resolution['tenantId'],
      caseId: 'cas_test0001abcd' as Resolution['caseId'],
      problemId: 'prb_test0001abcd' as Resolution['problemId'],
      verdict: 'resolved',
      method: 'provider_confirmation',
      verifierId: 'heating',
      summary: 'Ignition electrode replaced by Haustechnik Kowalczyk, boiler runs, flat warm again',
      evidenceIds: [],
      actionIds: [],
      verifiedBy: {
        kind: 'external',
        id: 'Haustechnik Kowalczyk',
        displayName: 'Haustechnik Kowalczyk',
      },
      verifiedAt: '2026-11-30T15:00:00.000Z',
      cost: { amountMinor: 34_000, currency: 'EUR' },
      timeToResolveMinutes: 300,
    };
    const input = {
      resolution,
      signature: {
        category: 'heating_hot_water' as const,
        objectLabel: 'boiler',
        symptom: 'F.28 no ignition',
      },
      scope: { unitId: 'unt-a80ad179fd0b', reservationId: 'rsv-3eeb36b503f1' },
      attemptedActions: ['Emergency technician visit', 'Ignition electrode replaced'],
    };
    const before = await tableCounts(database);
    const hit = HistoricalResolutionHitSchema.parse(
      await history.recordResolution(staffCtx(), input),
    );
    expect(hit.resolutionId).toBe('res_test0001abcd');
    expect(hit.cost).toEqual({ amountMinor: 34_000, currency: 'EUR' });
    await history.recordResolution(staffCtx(), input);
    const after = await tableCounts(database);
    const changed = Object.keys(after).filter((t) => after[t] !== before[t]);
    expect(changed.sort()).toEqual(['evidence', 'historical_resolutions', 'sources']);
    expect(after.historical_resolutions).toBe((before.historical_resolutions ?? 0) + 1);

    const found = await history.searchResolutions(staffCtx(), {
      q: 'ignition electrode replaced',
      unitId: 'unt-a80ad179fd0b',
    });
    expect(found.data[0]?.resolutionId).toBe('res_test0001abcd');
    const context = createContextService({ db: database.db, now: () => SNAPSHOT });
    const hits = await context.retrieve(staffCtx(), {
      text: 'ignition electrode replaced',
      anchors: { unitIds: ['unt-a80ad179fd0b'] },
    });
    const ev = hits.find((h) => h.item.sourceId === hit.sourceId);
    expect(ev?.item.verifiedOutcome).toBe(true);
    expect(ev?.item.kind).toBe('resolution');
    await expect(
      history.recordResolution({ ...staffCtx(), scopes: ['history:read'] }, input),
    ).rejects.toMatchObject({ type: 'insufficient_scope' });
  });

  it('recordFeedback stores a structured correction, retrievable, and touches no policy or event', async () => {
    const before = await tableCounts(database);
    const fb = FeedbackSchema.parse(
      await history.recordFeedback(staffCtx(), {
        caseId: 'cas_test0001abcd',
        runId: 'run_test0001abcd',
        target: { kind: 'run', id: 'run_test0001abcd' },
        category: 'wrong_action',
        originalRecommendation: 'Ask the guest to reset the boiler',
        correction: 'Do not ask the guest to reset again; send the technician',
        rationale: 'Work order 31360996 shows F.28 came back after a reset (pyroclastic marker)',
      }),
    );
    expect(fb.createdBy).toEqual({ kind: 'staff', id: 'sophie.wendt', displayName: null });
    const after = await tableCounts(database);
    const changed = Object.keys(after).filter((t) => after[t] !== before[t]);
    expect(changed.sort()).toEqual(['evidence', 'feedback', 'sources']);
    expect(after.events).toBe(0);

    const list = await history.listFeedback(staffCtx(), { caseId: 'cas_test0001abcd' });
    expect(list.data.map((f) => f.id)).toEqual([fb.id]);
    const context = createContextService({ db: database.db, now: () => SNAPSHOT });
    const hits = await context.retrieve(staffCtx(), { text: 'pyroclastic' });
    expect(hits[0]?.item.sourceType).toBe('feedback');
    await expect(
      history.recordFeedback(guestCtx('rsv-3eeb36b503f1'), {
        target: { kind: 'run', id: 'run_x' },
        category: 'other',
        correction: 'x',
        rationale: 'y',
      }),
    ).rejects.toMatchObject({ type: 'forbidden' });
  });
});
