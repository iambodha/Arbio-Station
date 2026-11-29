import {
  EvidenceItemSchema,
  EvidenceLinkSchema,
  EvidenceSchema,
  EvidenceSourceSchema,
} from '@arbio-station/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ContextService,
  createContextService,
  EvidenceServiceError,
  type RetrievalHit,
} from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { emails, evidence } from '../../src/db/evidence-schema.js';
import {
  agentCtx,
  guestCtx,
  type ImportedDb,
  importedDatabase,
  rawPackFile,
  SNAPSHOT,
  staffCtx,
  TENANT,
} from './fixture.js';

const src = (table: string, id: string) => sourceIdOf(TENANT, table, id);
const rankOf = (hits: readonly RetrievalHit[], sourceId: string) =>
  hits.findIndex((h) => h.item.sourceId === sourceId) + 1 || Number.POSITIVE_INFINITY;
const CASE_ID = 'cas_goldencase01';

describe('context service: golden retrieval (S5 §5) and permission-aware retrieval (D-011)', () => {
  let imported: ImportedDb;
  let database: Database;
  let svc: ContextService;

  beforeAll(async () => {
    imported = await importedDatabase();
    database = imported.database;
    svc = createContextService({
      db: database.db,
      now: () => SNAPSHOT,
      caseAnchors: async (_ctx, caseId) =>
        caseId === CASE_ID
          ? {
              reservationIds: ['rsv-03585cf0370c'],
              text: 'no hot water, shower ice cold, radiators cold',
            }
          : null,
    });
  });
  afterAll(() => database.close());

  it('S02 lock battery: device, past battery fix, keybox knowledge, unit notes and the stay come back ranked', async () => {
    const hits = await svc.retrieve(staffCtx(), {
      anchors: { reservationIds: ['rsv-198d6c3f0eda'], deviceIds: ['sml-a8eb8ee4c426'] },
      text: 'smart lock battery low keypad backup key box',
      limit: 25,
    });
    for (const h of hits) {
      EvidenceItemSchema.parse(h.item);
      EvidenceSchema.parse(h.evidence);
    }
    const top10 = hits.slice(0, 10).map((h) => h.item.sourceId);
    expect(top10).toContain(src('devices', 'sml-a8eb8ee4c426'));
    expect(top10).toContain(src('historical_resolutions', 'hr-wo-31917320'));
    expect(top10).toContain(src('work_orders', '31917320'));
    expect(top10).toContain(src('knowledge_articles', 'kne-c0ef2ad3446e'));
    expect(top10).toContain(src('units', 'unt-04d1cfc2733a'));
    // The stay's own thread (mostly automated check-in templates, ranked lower) is still returned.
    expect(
      rankOf(hits, src('conversations', 'd587d360-6b38-477e-abde-294f2156ba58')),
    ).toBeLessThanOrEqual(25);
    const fix = hits.find(
      (h) => h.item.sourceId === src('historical_resolutions', 'hr-wo-31917320'),
    );
    expect(fix?.item.kind).toBe('resolution');
    expect(fix?.item.verifiedOutcome).toBe(true);
    expect(fix?.item.relevanceReason).toMatch(/same unit/i);
    expect(fix?.item.relevanceReason).toMatch(/battery/);
    // Ranks are 1..n in order of score.
    expect(hits.map((h) => h.item.rank)).toEqual(hits.map((_, i) => i + 1));
    const scores = hits.map((h) => h.item.score ?? 0);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('S01 heating: the F.28 precedent jobs, their verified fix, the boiler article and the replacement quote', async () => {
    const hits = await svc.retrieve(staffCtx(), {
      anchors: { reservationIds: ['rsv-3eeb36b503f1'] },
      text: 'heating stopped, boiler shows F.28, cold flat, no hot water, toddler',
      limit: 20,
    });
    expect(rankOf(hits, src('work_orders', '31360996'))).toBeLessThanOrEqual(10);
    expect(rankOf(hits, src('work_orders', '31370298'))).toBeLessThanOrEqual(10);
    expect(rankOf(hits, src('historical_resolutions', 'hr-wo-31360996'))).toBeLessThanOrEqual(5);
    expect(rankOf(hits, src('knowledge_articles', 'kne-0c2424dac83b'))).toBeLessThanOrEqual(10);
    expect(
      rankOf(hits, src('conversations', 'fe0122b6-b3de-4b19-aa88-2d79eaf3f62f')),
    ).toBeLessThanOrEqual(5);
    // German boiler quote (Gastherme) found through the EN↔DE glossary + same building.
    expect(rankOf(hits, src('emails', '521d6787-9c6b-4b4b-a3f9-3f61714bd89f'))).toBeLessThanOrEqual(
      20,
    );
  });

  it('S04 cold shower: the unread HV heating notice for the front building is found without a site visit', async () => {
    const [notice] = await database.db
      .select({ b: emails.resolvedBuildingId, p: emails.resolvedPropertyId })
      .from(emails)
      .where(sql`${emails.id} = '9acba215-6b9d-4140-afae-b387688639c7'`);
    expect(notice).toEqual({ b: 'bld-c4dd6b9eba2c', p: 'prp-0efd576848a5' });
    const hits = await svc.retrieve(staffCtx(), {
      anchors: { reservationIds: ['rsv-03585cf0370c'] },
      text: 'cold shower, no hot water, radiators cold',
      limit: 20,
    });
    expect(rankOf(hits, src('emails', '9acba215-6b9d-4140-afae-b387688639c7'))).toBeLessThanOrEqual(
      12,
    );
    expect(rankOf(hits, src('properties', 'bld-c4dd6b9eba2c'))).toBeLessThanOrEqual(20);
    expect(rankOf(hits, src('knowledge_articles', 'kne-354d3eb61abf'))).toBeLessThanOrEqual(20);
    const mail = hits.find(
      (h) => h.item.sourceId === src('emails', '9acba215-6b9d-4140-afae-b387688639c7'),
    );
    expect(mail?.item.relevanceReason).toMatch(/same building/i);
  });

  it('S09 wifi: the router replacement outranks the stale Vodafone article, which is flagged (D-012)', async () => {
    const hits = await svc.retrieve(staffCtx(), {
      anchors: { reservationIds: ['rsv-c3c3c18f9dec'] },
      text: 'internet down, wifi router not working',
      limit: 40,
    });
    const fixRank = rankOf(hits, src('historical_resolutions', 'hr-wo-31906841'));
    expect(fixRank).toBeLessThanOrEqual(3);
    const stale = hits.find(
      (h) => h.item.sourceId === src('knowledge_articles', 'kne-4ce8284acf81'),
    );
    expect(stale).toBeDefined();
    expect(stale?.signals.freshnessState).toBe('stale_suspected');
    expect(stale?.item.relevanceReason).toMatch(/outdated/);
    expect(rankOf(hits, src('knowledge_articles', 'kne-4ce8284acf81'))).toBeGreaterThan(
      rankOf(hits, src('work_orders', '31906841')),
    );
  });

  it('a guest only ever receives guest-visible evidence of their own stay', async () => {
    const ctx = guestCtx('rsv-198d6c3f0eda');
    const queries = [
      { text: 'lock battery code key box door wifi heating hot water' },
      { text: 'bed bugs bites itchy' },
      { text: 'owner budget technician quote invoice' },
      // explicit anchors of someone else's stay must not widen the scope
      {
        anchors: { reservationIds: ['rsv-03585cf0370c'], unitIds: ['unt-cab3955b7c25'] },
        text: 'hot water',
      },
    ];
    const scope = [
      'rsv-198d6c3f0eda',
      'unt-04d1cfc2733a',
      'bld-c4dd6b9eba2c',
      'prp-0efd576848a5',
      'cty-a263a36bd223',
    ];
    let total = 0;
    for (const q of queries) {
      const hits = await svc.retrieve(ctx, { ...q, limit: 100 });
      total += hits.length;
      for (const h of hits) {
        expect(h.item.visibility).toBe('guest');
        expect(['message', 'conversation', 'unit', 'property', 'knowledge_article']).toContain(
          h.item.sourceType,
        );
        const [row] = await database.db
          .select({ anchors: evidence.anchorIds, reservationId: evidence.reservationId })
          .from(evidence)
          .where(sql`${evidence.id} = ${h.item.evidenceId}`);
        expect(row?.reservationId === null || row?.reservationId === 'rsv-198d6c3f0eda').toBe(true);
        for (const a of row?.anchors ?? []) {
          if (!a.startsWith('gst_')) expect(scope).toContain(a);
        }
      }
    }
    expect(total).toBeGreaterThan(5);
    // Staff and internal sources are not reachable for a guest even by id.
    await expect(
      svc.getSource(ctx, src('emails', '9acba215-6b9d-4140-afae-b387688639c7')),
    ).rejects.toMatchObject({
      type: 'not_found',
    });
    await expect(
      svc.getSource(ctx, src('conversations', '290d5833-b129-460f-a3b2-d07888a8a188')),
    ).rejects.toMatchObject({
      type: 'not_found',
    });
    const own = await svc.getSource(
      ctx,
      src('conversations', 'd587d360-6b38-477e-abde-294f2156ba58'),
    );
    expect(own.source.visibility).toBe('guest');
  });

  it('never returns an access secret in an excerpt, only typed placeholders', async () => {
    const codes = rawPackFile<{ accessCodes: { code: string }[] }>(
      'smart_locks.json',
    ).accessCodes.map((c) => c.code);
    const hits = await svc.retrieve(staffCtx(), {
      text: 'code key box door wifi password pickup locker',
      limit: 200,
    });
    expect(hits.length).toBeGreaterThan(50);
    const text = hits.map((h) => `${h.item.title}\n${h.item.excerpt}`).join('\n');
    expect(codes.filter((c) => text.includes(c))).toHaveLength(0);
    expect(text).toMatch(
      /⟦secret:(door_code|keybox_code|locker_code|access_code|wifi_password):sec_[0-9a-f]{32}⟧/,
    );
  });

  it('the agent never receives ai_eligible=false knowledge; staff do', async () => {
    const q = { text: 'what the automatic replies answer auto-reply', limit: 50 } as const;
    const internal = src('knowledge_articles', 'kne-8cce5f74aeba');
    expect((await svc.retrieve(staffCtx(), q)).some((h) => h.item.sourceId === internal)).toBe(
      true,
    );
    expect((await svc.retrieve(agentCtx(), q)).some((h) => h.item.sourceId === internal)).toBe(
      false,
    );
  });

  it('restricted evidence needs evidence:read_restricted; no scope, no evidence', async () => {
    await database.exec(`
      insert into evidence (tenant_id, id, source_id, source_type, visibility, title, excerpt, captured_at,
        content_hash, anchor_ids, source_lineage)
      select tenant_id, 'evd_restrictedtest01', source_id, source_type, 'restricted', 'Owner payout dispute',
        'Owner payout dispute zebracorn', captured_at, content_hash, anchor_ids, source_lineage
      from evidence limit 1`);
    const q = { text: 'zebracorn' };
    expect(await svc.retrieve(staffCtx(), q)).toHaveLength(0);
    const lead = await svc.retrieve(staffCtx(['evidence:read_restricted']), q);
    expect(lead.map((h) => h.item.evidenceId)).toContain('evd_restrictedtest01');
    await expect(svc.retrieve({ ...staffCtx(), scopes: [] }, q)).rejects.toBeInstanceOf(
      EvidenceServiceError,
    );
  });

  it('getSource returns the original record with provenance and redactions (D-013)', async () => {
    const id = src('emails', '809c7b4d-424e-4c9c-a73a-828c40769c48');
    const s = EvidenceSourceSchema.parse(await svc.getSource(staffCtx(), id));
    expect(s.source.sourceType).toBe('email');
    expect(s.source.externalRef).toBe('809c7b4d-424e-4c9c-a73a-828c40769c48');
    expect(s.provenance.importRunId).toBe(imported.report.importBatchId);
    expect(s.content.format).toBe('text');
    if (s.content.format === 'text')
      expect(s.content.text).toMatch(/⟦secret:door_code:sec_[0-9a-f]{32}⟧#/);
    expect(s.redactions).toContainEqual({ path: '/text', reason: 'secret' });
    const stale = await svc.getSource(staffCtx(), src('knowledge_articles', 'kne-4ce8284acf81'));
    expect(stale.source.effectiveUntil).toBe('2026-11-15T14:30:00.000Z');
    await expect(svc.getSource(staffCtx(), 'src_doesnotexist0000')).rejects.toMatchObject({
      type: 'not_found',
    });
  });

  it('rankEvidence: case anchors, pinned links first, kind filter and cursor paging', async () => {
    const [mailEvidence] = await database.db
      .select({ id: evidence.id })
      .from(evidence)
      .where(sql`${evidence.sourceId} = ${src('emails', '9acba215-6b9d-4140-afae-b387688639c7')}`);
    const link = await svc.linkEvidence(staffCtx(), {
      evidenceId: mailEvidence?.id ?? '',
      target: { kind: 'case', id: CASE_ID },
      relation: 'supports',
      relevanceReason: 'HV notice explains the outage',
    });
    EvidenceLinkSchema.parse(link);
    const first = await svc.rankEvidence(staffCtx(), { caseId: CASE_ID }, { limit: 5 });
    expect(first.data).toHaveLength(5);
    expect(first.data[0]?.evidenceId).toBe(mailEvidence?.id);
    expect(first.data[0]?.relevanceReason).toMatch(/^HV notice explains the outage/);
    expect(first.meta.nextCursor).not.toBeNull();
    const second = await svc.rankEvidence(
      staffCtx(),
      { caseId: CASE_ID },
      { limit: 5, cursor: first.meta.nextCursor },
    );
    expect(second.data.map((d) => d.rank)).toEqual([6, 7, 8, 9, 10]);
    expect(new Set([...first.data, ...second.data].map((d) => d.evidenceId)).size).toBe(10);
    const repairs = await svc.rankEvidence(
      staffCtx(),
      { caseId: CASE_ID },
      { limit: 20 },
      { kinds: ['repair'] },
    );
    expect(repairs.data.length).toBeGreaterThan(0);
    for (const r of repairs.data) expect(r.kind).toBe('repair');
    const source = await svc.getSource(
      staffCtx(),
      src('emails', '9acba215-6b9d-4140-afae-b387688639c7'),
    );
    expect(source.linkedCaseIds).toEqual([CASE_ID]);
    await expect(
      svc.rankEvidence(staffCtx(), { caseId: 'cas_unknowncase0' }),
    ).rejects.toMatchObject({ type: 'not_found' });
    await expect(
      svc.rankEvidence(staffCtx(), { caseId: CASE_ID }, { cursor: 'bogus!' }),
    ).rejects.toMatchObject({
      type: 'cursor_invalid',
    });
  });
});
