import { and, eq, isNull, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ContextService, createContextService } from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { evidence, reservations, sources } from '../../src/db/evidence-schema.js';
import { guestCtx, importedDatabase, SNAPSHOT, staffCtx, TENANT } from './fixture.js';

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
