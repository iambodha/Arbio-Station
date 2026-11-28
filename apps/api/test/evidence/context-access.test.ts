import { and, eq, isNull, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ContextService,
  createContextService,
  legacyTicketTreeAnchors,
} from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { evidence, reservations, sources } from '../../src/db/evidence-schema.js';
import { ticketTree } from '../../src/db/schema.js';
import { createHistoryService } from '../../src/history/index.js';
import {
  addForeignTenant,
  FOREIGN,
  guestCtx,
  importedDatabase,
  SNAPSHOT,
  staffCtx,
  TENANT,
  TEST_CIPHER,
} from './fixture.js';

const src = (table: string, id: string) => sourceIdOf(TENANT, table, id);
const GUEST_A = 'rsv-198d6c3f0eda';
const UNIT_A = 'unt-04d1cfc2733a';
const CONV_A = src('conversations', 'd587d360-6b38-477e-abde-294f2156ba58');

describe('getSource: linked case ids are authorized, not leaked (R-W1 major 3)', () => {
  let database: Database;
  let svc: ContextService;
  let guestB: string;
  /** A guest-visible source both stays may open (unit / building / city knowledge). */
  let sharedSource: string;

  const evidenceOf = async (sourceId: string) => {
    const [row] = await database.db
      .select({ id: evidence.id })
      .from(evidence)
      .where(and(eq(evidence.sourceId, sourceId), eq(evidence.visibility, 'guest')));
    if (!row) throw new Error('no guest evidence');
    return row.id;
  };
  const link = (evidenceId: string, caseId: string) =>
    svc.linkEvidence(staffCtx(['evidence:read_restricted']), {
      evidenceId,
      target: { kind: 'case', id: caseId },
      relation: 'context',
      relevanceReason: 'test link',
    });

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    svc = createContextService({ db: database.db, now: () => SNAPSHOT });
    const [other] = await database.db
      .select({ id: reservations.id })
      .from(reservations)
      .where(and(eq(reservations.unitId, UNIT_A), ne(reservations.id, GUEST_A)));
    guestB = other?.id ?? '';
    expect(guestB).not.toBe('');
    const candidates = await database.db
      .selectDistinct({ id: sources.id })
      .from(sources)
      .innerJoin(
        evidence,
        and(eq(evidence.tenantId, sources.tenantId), eq(evidence.sourceId, sources.id)),
      )
      .where(
        and(
          eq(sources.visibility, 'guest'),
          isNull(sources.reservationId),
          eq(evidence.visibility, 'guest'),
        ),
      )
      .orderBy(sources.id);
    for (const c of candidates) {
      const opens = async (r: string) =>
        svc.getSource(guestCtx(r), c.id).then(
          () => true,
          () => false,
        );
      if ((await opens(GUEST_A)) && (await opens(guestB))) {
        sharedSource = c.id;
        break;
      }
    }
    expect(sharedSource).toBeDefined();
    // The guest's own thread linked (by staff) to a case about someone else (reviewer probe 2).
    await link(await evidenceOf(CONV_A), 'cas_otherguest0001');
    // A shared source (visible to both stays) linked to a case about stay A.
    await link(await evidenceOf(sharedSource), 'cas_stayofguesta01');
    // A restricted evidence row of the same thread linked to a restricted case.
    await database.exec(`
      insert into evidence (tenant_id, id, source_id, source_type, visibility, title, excerpt, captured_at,
        content_hash, anchor_ids, source_lineage)
      select tenant_id, 'evd_restrictedlink1', source_id, source_type, 'restricted', title, 'restricted note',
        captured_at, content_hash, anchor_ids, source_lineage
      from evidence where tenant_id = '${TENANT}' and source_id = '${CONV_A}' limit 1`);
    await link('evd_restrictedlink1', 'cas_restricted0001');
  });
  afterAll(() => database.close());

  it('a guest gets no case ids for their own thread or a shared unit source', async () => {
    const own = await svc.getSource(guestCtx(GUEST_A), CONV_A);
    expect(own.source.visibility).toBe('guest');
    expect(own.linkedCaseIds).toEqual([]);
    expect((await svc.getSource(guestCtx(GUEST_A), sharedSource)).linkedCaseIds).toEqual([]);
    expect((await svc.getSource(guestCtx(guestB), sharedSource)).linkedCaseIds).toEqual([]);
  });

  it('staff get links only through evidence they may see', async () => {
    expect((await svc.getSource(staffCtx(), CONV_A)).linkedCaseIds).toEqual(['cas_otherguest0001']);
    expect(
      (await svc.getSource(staffCtx(['evidence:read_restricted']), CONV_A)).linkedCaseIds,
    ).toEqual(['cas_otherguest0001', 'cas_restricted0001']);
  });

  it('with a case authorizer, each actor gets exactly the cases it may know (two reservations)', async () => {
    const authorized = createContextService({
      db: database.db,
      now: () => SNAPSHOT,
      authorizedCaseIds: async (ctx, ids) => {
        if (ctx.actor.kind !== 'guest') return ids;
        const own = ctx.actor.reservationId === GUEST_A ? ['cas_stayofguesta01'] : [];
        return ids.filter((id) => own.includes(id));
      },
    });
    expect((await authorized.getSource(guestCtx(GUEST_A), sharedSource)).linkedCaseIds).toEqual([
      'cas_stayofguesta01',
    ]);
    expect((await authorized.getSource(guestCtx(guestB), sharedSource)).linkedCaseIds).toEqual([]);
    expect((await authorized.getSource(guestCtx(GUEST_A), CONV_A)).linkedCaseIds).toEqual([]);
    expect((await authorized.getSource(staffCtx(), sharedSource)).linkedCaseIds).toEqual([
      'cas_stayofguesta01',
    ]);
  });
});

describe('case resolution is tenant-scoped (R-W1 major 4)', () => {
  let database: Database;
  const OWN_CASE = 'cas_legacyown0001';
  const FOREIGN_CASE = 'cas_legacyforeign1';
  const foreignCtx = () => ({ ...staffCtx(), tenantId: FOREIGN.tenantId as never });

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    await addForeignTenant(database);
    const insert = (id: string, title: string, refs: unknown) =>
      database.db.insert(ticketTree).values({
        ticketId: id,
        streamId: `stream-${id}`,
        kind: 'case',
        title,
        status: 'open',
        priority: 'high',
        owningTeam: 'property_management_de',
        snapshot: { refs, category: 'access' },
        updatedAt: SNAPSHOT,
      });
    await insert(OWN_CASE, 'Private legacy title', { reservationIds: [GUEST_A] });
    await insert(FOREIGN_CASE, 'Other tenant legacy title', {
      reservationIds: [FOREIGN.reservationId],
      unitIds: [FOREIGN.unitId],
    });
  });
  afterAll(() => database.close());

  it('without an injected resolver, case searches fail closed (no global lookup)', async () => {
    const svc = createContextService({ db: database.db, now: () => SNAPSHOT });
    await expect(svc.rankEvidence(staffCtx(), { caseId: OWN_CASE })).rejects.toMatchObject({
      type: 'not_found',
    });
    const history = createHistoryService({ db: database.db, cipher: TEST_CIPHER });
    await expect(
      history.searchResolutions(staffCtx(), { similarToCaseId: OWN_CASE }),
    ).rejects.toMatchObject({ type: 'not_found' });
  });

  it('the legacy adapter answers only its bound tenant, and only with refs that tenant owns', async () => {
    const bound = legacyTicketTreeAnchors(database.db, { tenantId: TENANT });
    const own = await bound(staffCtx(), OWN_CASE);
    expect(own?.reservationIds).toEqual([GUEST_A]);
    expect(own?.text).toMatch(/Private legacy title/);
    // Reviewer probe 6: an unrelated tenant gets nothing (no title, no refs, no existence).
    expect(await bound(foreignCtx(), OWN_CASE)).toBeNull();
    // A case whose refs all belong to another tenant is not this tenant's case.
    expect(await bound(staffCtx(), FOREIGN_CASE)).toBeNull();
    // Misbound to the other tenant: its own case resolves, ours (refs in TENANT) does not.
    const misbound = legacyTicketTreeAnchors(database.db, { tenantId: FOREIGN.tenantId });
    expect(await misbound(foreignCtx(), OWN_CASE)).toBeNull();
    expect((await misbound(foreignCtx(), FOREIGN_CASE))?.unitIds).toEqual([FOREIGN.unitId]);
    expect(await misbound(staffCtx(), FOREIGN_CASE)).toBeNull();

    const svc = createContextService({ db: database.db, now: () => SNAPSHOT, caseAnchors: bound });
    expect((await svc.rankEvidence(staffCtx(), { caseId: OWN_CASE })).data.length).toBeGreaterThan(
      0,
    );
    await expect(svc.rankEvidence(foreignCtx(), { caseId: OWN_CASE })).rejects.toMatchObject({
      type: 'not_found',
    });
  });
});
