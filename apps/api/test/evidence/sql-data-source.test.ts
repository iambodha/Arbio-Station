import { type ArbioDataSource, loadArbioDataSource } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSqlArbioDataSource } from '../../src/context/index.js';
import type { Database } from '../../src/db/client.js';
import { accessSecretReads } from '../../src/db/evidence-schema.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { importedDatabase, rawPackFile, systemCtx, TENANT, TEST_CIPHER } from './fixture.js';

/** Every read method of the port, applied to every id of the pack. */
const snapshotOf = (ds: ArbioDataSource) => {
  const units = ds.units().map((u) => u.resourceId);
  const reservations = units.flatMap((u) => ds.reservationsForUnit(u).map((r) => r.resourceId));
  const buildings = [...new Set(units.map((u) => ds.buildingIdOf(u)))].filter(Boolean) as string[];
  const from = ds.snapshotAt;
  const to = new Date(from.getTime() + 7 * 24 * 3600_000);
  return {
    snapshotAt: ds.snapshotAt.toISOString(),
    units: ds.units(),
    resolved: units.map((u) => ds.resolveUnit(u)),
    layers: buildings.map((b) => ds.layer(b)),
    unitsInBuilding: buildings.map((b) => ds.unitsInBuilding(b).map((u) => u.resourceId)),
    unitsInCity: ['Berlin', 'Wien'].map((c) => ds.unitsInCity(c).map((u) => u.resourceId)),
    reservations: reservations.map((r) => ds.reservation(r)),
    times: reservations.map((r) => {
      const res = ds.reservation(r);
      return res ? ds.reservationTimes(res) : null;
    }),
    overlapping: units.map((u) => ds.reservationsOverlapping(u, from, to).map((r) => r.resourceId)),
    activeAndUpcoming: buildings.map((b) => ds.activeAndUpcoming({ buildingId: b }, from, to)),
    people: ds.people(),
    teams: (['guest_comm_de_at', 'property_management_de', 'central_ops'] as const).map((t) =>
      ds.teamAvailability(t, from),
    ),
    jobs: ds.jobs(),
    jobsForReservation: reservations.map((r) => ds.jobsForReservation(r)),
    locks: ds.smartLocks(),
    unitsForLock: ds.smartLocks().map((l) => ds.unitIdsForLock(l.resourceId)),
    codes: reservations.map((r) => ds.accessCodesForReservation(r)),
    knowledge: units.map((u) => ds.knowledgeForUnit(u).map((k) => k.resourceId)),
    knowledgeRecords: units.flatMap((u) => ds.knowledgeLinkedTo(u)),
    conversations: reservations.map((r) => ds.conversationsForReservation(r)),
    emails: ds.emails(),
    situations: ds.situations(),
  };
};

describe('ArbioDataSource on SQL', () => {
  let database: Database;
  let json: ArbioDataSource;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    json = await loadArbioDataSource(DEFAULT_DATA_DIR);
  });
  afterAll(() => database.close());

  it('with legacy reveal: answers every port method exactly like the JSON pack', async () => {
    const sqlSource = await loadSqlArbioDataSource(database.db, {
      tenantId: TENANT,
      reveal: { cipher: TEST_CIPHER, ctx: systemCtx(), purpose: 'legacy station data source' },
    });
    expect(snapshotOf(sqlSource)).toEqual(snapshotOf(json));
    const reads = await database.db.select().from(accessSecretReads);
    expect(reads.length).toBeGreaterThan(80);
    expect(new Set(reads.map((r) => r.purpose))).toEqual(new Set(['legacy station data source']));
  });

  it('by default: same records and relations, but every secret is a placeholder', async () => {
    const sqlSource = await loadSqlArbioDataSource(database.db, { tenantId: TENANT });
    const a = snapshotOf(sqlSource);
    const b = snapshotOf(json);
    expect(a.units.map((u) => u.resourceId)).toEqual(b.units.map((u) => u.resourceId));
    expect(a.overlapping).toEqual(b.overlapping);
    expect(a.knowledge).toEqual(b.knowledge);
    expect(a.unitsForLock).toEqual(b.unitsForLock);
    expect(a.activeAndUpcoming).toEqual(b.activeAndUpcoming);

    const text = JSON.stringify(a);
    const codes = rawPackFile<{ accessCodes: { code: string }[] }>('smart_locks.json').accessCodes;
    const leaked = codes.filter((c) => new RegExp(`(?<!\\d)${c.code}(?!\\d)`).test(text));
    expect(leaked).toHaveLength(0);
    for (const day of a.codes.flat())
      expect(day.code).toMatch(/^⟦secret:access_code:sec_[0-9a-f]{32}⟧$/);
    for (const u of a.units) {
      expect((u.profile as { wifiDetails?: { password?: string } }).wifiDetails?.password).toMatch(
        /^⟦secret:wifi_password:sec_[0-9a-f]{32}⟧$/,
      );
    }
  });

  it('refuses an unknown tenant', async () => {
    await expect(
      loadSqlArbioDataSource(database.db, { tenantId: 'ten_0000000000000000' }),
    ).rejects.toThrow(/no imported data/);
  });
});
