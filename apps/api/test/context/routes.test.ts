import {
  EvidenceItemPageSchema,
  EvidenceSourceSchema,
  PropertyDetailSchema,
  PropertyOccupancySchema,
  PropertyPageSchema,
  ReservationDetailSchema,
  ReservationPageSchema,
  UnitDetailSchema,
} from '@arbio-station/contracts';
import { SimulatedClock } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { importedDatabase, SNAPSHOT, TENANT, TEST_CIPHER } from '../evidence/fixture.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';

describe('/v1 context routes (sources, case evidence, properties, units, reservations)', () => {
  let database: Database;
  let t: TestApp;
  let cookie: string;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    // Add a foreign tenant with valid hex IDs to verify strict tenant scoping on every route.
    await database.exec(`
      insert into tenants (id, slug, name, default_timezone, default_language, source_lineage)
        values ('ten_deadbeefdeadbeefdeadbeefdeadbeef', 'foreign', 'Foreign', 'Europe/Berlin', 'de', '{}'::jsonb);
      insert into properties (tenant_id, source_lineage, id, layer, parent_id, pms_id, id_reference, name, time_zone)
        select 'ten_deadbeefdeadbeefdeadbeefdeadbeef', source_lineage, id, layer, null, pms_id, id_reference, name, time_zone
        from properties where tenant_id = '${TENANT}' and layer <> 'building';
      insert into properties (tenant_id, source_lineage, id, layer, parent_id, pms_id, id_reference, name, time_zone)
        select 'ten_deadbeefdeadbeefdeadbeefdeadbeef', source_lineage, 'bld-deadbeef0001', layer, null, 'pms-for-bld', id_reference, 'Foreign Building', time_zone
        from properties where tenant_id = '${TENANT}' and layer = 'building' limit 1;
      insert into units (tenant_id, source_lineage, id, building_id, property_id, city_id, pms_id, id_reference,
          name, unit_type, max_occupancy, bedrooms, max_pets_allowed, time_zone)
        select 'ten_deadbeefdeadbeefdeadbeefdeadbeef', source_lineage, 'unt-deadbeef0001', 'bld-deadbeef0001', property_id, city_id,
          'pms-for-unt', id_reference, 'Foreign Flat', unit_type, max_occupancy, bedrooms, max_pets_allowed, time_zone
        from units where tenant_id = '${TENANT}' limit 1;
      insert into reservations (tenant_id, source_lineage, id, unit_id, channel_name, lifecycle_state, payment_state,
          arrival_date, departure_date, check_in_time, check_out_time, check_in_at, check_out_at, time_zone,
          adults, children, infants, pets)
        select 'ten_deadbeefdeadbeefdeadbeefdeadbeef', source_lineage, 'rsv-deadbeef0001', 'unt-deadbeef0001', channel_name, lifecycle_state,
          payment_state, arrival_date, departure_date, check_in_time, check_out_time, check_in_at, check_out_at,
          time_zone, adults, children, infants, pets
        from reservations where tenant_id = '${TENANT}' limit 1;
    `);
    t = await createTestApp(
      {
        clock: new SimulatedClock(SNAPSHOT),
        operations: { cipher: TEST_CIPHER },
      },
      {},
      { database },
    );
    cookie = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));
  });

  afterAll(async () => {
    await t.close();
    await database.close();
  });

  it('GET /v1/sources/:sourceId returns original source with provenance and 404s unknown/foreign', async () => {
    const sourceId = sourceIdOf(TENANT, 'emails', '809c7b4d-424e-4c9c-a73a-828c40769c48');
    const res = await jsonRequest(t, 'GET', `/v1/sources/${sourceId}`, undefined, cookie);
    expect(res.status).toBe(200);
    const parsed = EvidenceSourceSchema.parse(await res.json());
    expect(parsed.source.id).toBe(sourceId);
    expect(parsed.source.sourceType).toBe('email');

    const missing = await jsonRequest(
      t,
      'GET',
      '/v1/sources/src_00000000000000000000000000000000',
      undefined,
      cookie,
    );
    expect(missing.status).toBe(404);
  });

  it('GET /v1/cases/:caseId/evidence returns 404 problem+json for unknown case', async () => {
    const res = await jsonRequest(
      t,
      'GET',
      '/v1/cases/cas_01jdq7m3k2a9x8c7v6b5n4m3k2/evidence?kind=repair&q=boiler',
      undefined,
      cookie,
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      type: 'not_found',
      operationId: 'listCaseEvidence',
    });
    expect(EvidenceItemPageSchema).toBeDefined();
  });

  it('GET /v1/properties and GET /v1/properties/:propertyId list and inspect tenant hierarchy', async () => {
    const all = await jsonRequest(t, 'GET', '/v1/properties', undefined, cookie);
    expect(all.status).toBe(200);
    const allPage = PropertyPageSchema.parse(await all.json());
    expect(allPage.data).toHaveLength(11);
    expect(allPage.data.some((p) => p.id === 'bld-deadbeef0001')).toBe(false);

    const filtered = await jsonRequest(
      t,
      'GET',
      '/v1/properties?layer=property&q=Lindenhof',
      undefined,
      cookie,
    );
    expect(filtered.status).toBe(200);
    const filteredPage = PropertyPageSchema.parse(await filtered.json());
    expect(filteredPage.data.map((p) => p.id)).toEqual(['prp-0efd576848a5']);
    expect(filteredPage.data[0]?.address?.postalCode).toBe('10437');

    const detailRes = await jsonRequest(
      t,
      'GET',
      '/v1/properties/prp-0efd576848a5',
      undefined,
      cookie,
    );
    expect(detailRes.status).toBe(200);
    const detail = PropertyDetailSchema.parse(await detailRes.json());
    expect(detail.property.name).toBe('Lindenhof');
    expect(detail.children.length).toBeGreaterThanOrEqual(2);
    expect(detail.units.length).toBeGreaterThan(0);

    const foreignRes = await jsonRequest(
      t,
      'GET',
      '/v1/properties/bld-deadbeef0001',
      undefined,
      cookie,
    );
    expect(foreignRes.status).toBe(404);
  });

  it('GET /v1/properties/:propertyId/occupancy computes day-by-day unit occupancy and validates range', async () => {
    const occRes = await jsonRequest(
      t,
      'GET',
      '/v1/properties/prp-0efd576848a5/occupancy?from=2026-11-27&to=2026-11-30',
      undefined,
      cookie,
    );
    expect(occRes.status).toBe(200);
    const occ = PropertyOccupancySchema.parse(await occRes.json());
    expect(occ.propertyId).toBe('prp-0efd576848a5');
    expect(occ.units.length).toBeGreaterThan(0);
    for (const u of occ.units) {
      expect(u.days.map((d) => d.date)).toEqual([
        '2026-11-27',
        '2026-11-28',
        '2026-11-29',
        '2026-11-30',
      ]);
    }

    const inverted = await jsonRequest(
      t,
      'GET',
      '/v1/properties/prp-0efd576848a5/occupancy?from=2026-11-30&to=2026-11-27',
      undefined,
      cookie,
    );
    expect(inverted.status).toBe(400);
    expect(await inverted.json()).toMatchObject({ type: 'validation_failed' });
  });

  it('GET /v1/units/:unitId returns unit detail with current/upcoming reservations and equipment', async () => {
    const res = await jsonRequest(t, 'GET', '/v1/units/unt-04d1cfc2733a', undefined, cookie);
    expect(res.status).toBe(200);
    const detail = UnitDetailSchema.parse(await res.json());
    expect(detail.unit.id).toBe('unt-04d1cfc2733a');
    expect(detail.unit.name).toBe('Lindenhof Studio 11');
    expect(
      [detail.currentReservation?.id, ...detail.upcomingReservations.map((r) => r.id)].filter(
        Boolean,
      ),
    ).toContain('rsv-198d6c3f0eda');
    expect(detail.equipment.length).toBeGreaterThan(0);

    const activeUnitRes = await jsonRequest(
      t,
      'GET',
      '/v1/units/unt-a80ad179fd0b',
      undefined,
      cookie,
    );
    expect(activeUnitRes.status).toBe(200);
    const activeUnit = UnitDetailSchema.parse(await activeUnitRes.json());
    expect(activeUnit.currentReservation?.id).toBe('rsv-3eeb36b503f1');

    const foreignUnit = await jsonRequest(
      t,
      'GET',
      '/v1/units/unt-deadbeef0001',
      undefined,
      cookie,
    );
    expect(foreignUnit.status).toBe(404);
  });

  it('GET /v1/reservations and GET /v1/reservations/:reservationId search and inspect tenant stays', async () => {
    const listRes = await jsonRequest(
      t,
      'GET',
      '/v1/reservations?unitId=unt-04d1cfc2733a&limit=10',
      undefined,
      cookie,
    );
    expect(listRes.status).toBe(200);
    const page = ReservationPageSchema.parse(await listRes.json());
    expect(page.data.length).toBeGreaterThan(0);
    expect(page.data.every((r) => r.unitId === 'unt-04d1cfc2733a')).toBe(true);
    expect(page.data.some((r) => r.id === 'rsv-deadbeef0001')).toBe(false);

    const detailRes = await jsonRequest(
      t,
      'GET',
      '/v1/reservations/rsv-198d6c3f0eda',
      undefined,
      cookie,
    );
    expect(detailRes.status).toBe(200);
    const detail = ReservationDetailSchema.parse(await detailRes.json());
    expect(detail.reservation.id).toBe('rsv-198d6c3f0eda');
    expect(detail.unit?.id).toBe('unt-04d1cfc2733a');
    expect(detail.property?.id).toBe('prp-0efd576848a5');

    const foreignStay = await jsonRequest(
      t,
      'GET',
      '/v1/reservations/rsv-deadbeef0001',
      undefined,
      cookie,
    );
    expect(foreignStay.status).toBe(404);
  });
});
