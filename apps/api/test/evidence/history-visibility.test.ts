import type { RequestContext } from '@arbio-station/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type ContextService, createContextService } from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { createHistoryService, type HistoryService } from '../../src/history/index.js';
import { agentCtx, importedDatabase, SNAPSHOT, staffCtx, TENANT, TEST_CIPHER } from './fixture.js';

/**
 * R-W1 major 2 (D-011, D-012): history search applies the SAME source predicate as retrieval
 * (`sourceAccessFilter`: visibility, ai_eligible, superseded, effective dates) to the joined
 * source row. Each mutation is made on the `sources` row only (the reviewer's probe), and each
 * case is checked through both history searches and through `retrieve()`.
 */
const CONVERSATION = sourceIdOf(TENANT, 'conversations', 'd587d360-6b38-477e-abde-294f2156ba58');
const RESOLUTION = sourceIdOf(TENANT, 'historical_resolutions', 'hr-wo-31360996');
const RESERVATION = 'rsv-198d6c3f0eda';
const HEATING = { q: 'heating does not work, boiler shows F.28', unitId: 'unt-a80ad179fd0b' };

const agentWith = (extra: RequestContext['scopes']): RequestContext => ({
  ...agentCtx(),
  scopes: [...agentCtx().scopes, ...extra],
});

describe('history search uses the shared source filter', () => {
  let database: Database;
  let history: HistoryService;
  let context: ContextService;

  const setSource = (id: string, assignments: string) =>
    database.exec(
      `update sources set ${assignments} where tenant_id = '${TENANT}' and id = '${id}'`,
    );

  const conversationIds = async (ctx: RequestContext) =>
    (await history.searchConversations(ctx, { reservationId: RESERVATION })).data.map(
      (h) => h.sourceId,
    );
  const resolutionIds = async (ctx: RequestContext) =>
    (await history.searchResolutions(ctx, { ...HEATING, at: SNAPSHOT })).data.map(
      (h) => h.sourceId,
    );
  const retrievedSources = async (ctx: RequestContext, text: string, anchors = {}) =>
    (await context.retrieve(ctx, { text, anchors, limit: 200 })).map((h) => h.item.sourceId);

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    history = createHistoryService({ db: database.db, cipher: TEST_CIPHER, now: () => SNAPSHOT });
    context = createContextService({ db: database.db, now: () => SNAPSHOT });
  });
  beforeEach(async () => {
    for (const id of [CONVERSATION, RESOLUTION]) {
      await setSource(
        id,
        `visibility = 'staff', ai_eligible = true, freshness_state = 'current', superseded_by = null, effective_from = null, effective_until = null`,
      );
    }
  });
  afterAll(() => database.close());

  it('baseline: staff and the agent see both through history and retrieval', async () => {
    expect(await conversationIds(staffCtx())).toEqual([CONVERSATION]);
    expect(await conversationIds(agentCtx())).toEqual([CONVERSATION]);
    expect(await resolutionIds(staffCtx())).toContain(RESOLUTION);
    expect(await retrievedSources(staffCtx(), 'F.28', { unitIds: [HEATING.unitId] })).toContain(
      RESOLUTION,
    );
  });

  it('a restricted source needs evidence:read_restricted (reviewer probe 3)', async () => {
    await setSource(CONVERSATION, `visibility = 'restricted', ai_eligible = false`);
    await setSource(RESOLUTION, `visibility = 'restricted'`);
    expect(await conversationIds(staffCtx())).toEqual([]);
    expect(await resolutionIds(staffCtx())).not.toContain(RESOLUTION);
    expect(await retrievedSources(staffCtx(), 'F.28', { unitIds: [HEATING.unitId] })).not.toContain(
      RESOLUTION,
    );
    expect(
      await retrievedSources(staffCtx(), 'code', { reservationIds: [RESERVATION] }),
    ).not.toContain(CONVERSATION);

    const lead = staffCtx(['evidence:read_restricted']);
    expect(await conversationIds(lead)).toEqual([CONVERSATION]);
    expect(await resolutionIds(lead)).toContain(RESOLUTION);
    expect(await retrievedSources(lead, 'F.28', { unitIds: [HEATING.unitId] })).toContain(
      RESOLUTION,
    );
    // ai_eligible = false: the agent never gets it, even with the restricted scope.
    expect(await conversationIds(agentWith(['evidence:read_restricted']))).toEqual([]);
    expect(await resolutionIds(agentWith(['evidence:read_restricted']))).toContain(RESOLUTION);
  });

  it('an ai_eligible=false source is never given to the agent; staff still see it', async () => {
    await setSource(CONVERSATION, 'ai_eligible = false');
    await setSource(RESOLUTION, 'ai_eligible = false');
    expect(await conversationIds(agentCtx())).toEqual([]);
    expect(await resolutionIds(agentCtx())).not.toContain(RESOLUTION);
    expect(await retrievedSources(agentCtx(), 'F.28', { unitIds: [HEATING.unitId] })).not.toContain(
      RESOLUTION,
    );
    expect(await conversationIds(staffCtx())).toEqual([CONVERSATION]);
    expect(await resolutionIds(staffCtx())).toContain(RESOLUTION);
  });

  it('superseded and not-yet-effective sources are excluded everywhere', async () => {
    for (const assignments of [
      `freshness_state = 'superseded'`,
      `superseded_by = 'src_newerversion0001'`,
      `effective_from = '2026-12-24T00:00:00Z'`,
    ]) {
      await setSource(CONVERSATION, assignments);
      await setSource(RESOLUTION, assignments);
      expect(await conversationIds(staffCtx())).toEqual([]);
      expect(await resolutionIds(staffCtx())).not.toContain(RESOLUTION);
      expect(
        await retrievedSources(staffCtx(), 'F.28', { unitIds: [HEATING.unitId] }),
      ).not.toContain(RESOLUTION);
      await setSource(
        CONVERSATION,
        `freshness_state = 'current', superseded_by = null, effective_from = null`,
      );
      await setSource(
        RESOLUTION,
        `freshness_state = 'current', superseded_by = null, effective_from = null`,
      );
    }
    // Effective again from a past date: back.
    await setSource(RESOLUTION, `effective_from = '2026-01-01T00:00:00Z'`);
    expect(await resolutionIds(staffCtx())).toContain(RESOLUTION);
  });

  it('a source past its effective_until is returned but flagged and damped like stale', async () => {
    const before = (await context.retrieve(staffCtx(), { text: 'F.28', limit: 200 })).find(
      (h) => h.item.sourceId === RESOLUTION,
    );
    await setSource(RESOLUTION, `effective_until = '2026-11-01T00:00:00Z'`);
    const after = (await context.retrieve(staffCtx(), { text: 'F.28', limit: 200 })).find(
      (h) => h.item.sourceId === RESOLUTION,
    );
    expect(after?.signals.freshnessState).toBe('stale_suspected');
    expect(after?.item.relevanceReason).toMatch(/outdated/);
    expect(after?.item.score).toBeCloseTo((before?.item.score ?? 0) / 2, 3);
  });
});
