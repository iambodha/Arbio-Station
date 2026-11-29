import {
  type EvidenceItem,
  EvidenceItemPageSchema,
  EvidenceSourceSchema,
  GuestIdSchema,
  LanguageTagSchema,
  type OperationsRow,
  type Property,
  PropertyDetailSchema,
  PropertyIdSchema,
  PropertyOccupancySchema,
  PropertyPageSchema,
  type Reservation,
  ReservationDetailSchema,
  ReservationIdSchema,
  ReservationPageSchema,
  SourceIdSchema,
  type Unit,
  UnitDetailSchema,
  UnitIdSchema,
} from '@arbio-station/contracts';
import { and, asc, desc, eq, gte, inArray, lte, or, type SQL, sql } from 'drizzle-orm';
import type { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import {
  caseIdOf,
  contractOf,
  pageOfArray,
  parseOperationQuery,
  route,
} from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { guests, properties, reservations, unitEquipment, units } from '../db/evidence-schema.js';
import { ProblemError } from '../errors.js';
import { parseParams, sendPage } from '../http/index.js';
import { op, v1Router } from '../v1/kit.js';

const RESERVATION_STATUS: Readonly<Record<string, Reservation['status']>> = {
  pre_checkin: 'confirmed',
  confirmed: 'confirmed',
  during_stay: 'checked_in',
  checked_in: 'checked_in',
  completed: 'checked_out',
  checked_out: 'checked_out',
  cancelled: 'cancelled',
  no_show: 'no_show',
};

const OPEN_CASE_STATES = [
  'new',
  'investigating',
  'executing',
  'waiting',
  'verifying',
  'needs_human',
] as const;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');

const toProperty = (p: typeof properties.$inferSelect): Property => {
  const country = p.countryCode?.toUpperCase() ?? '';
  return {
    id: p.id as Property['id'],
    tenantId: p.tenantId as Property['tenantId'],
    layer: p.layer as Property['layer'],
    parentId: (p.parentId as Property['parentId']) ?? null,
    name: p.name.slice(0, 200),
    address:
      p.fullAddress && p.cityName && /^[A-Z]{2}$/.test(country)
        ? {
            line1: p.fullAddress.slice(0, 200),
            postalCode: p.zipCode ? p.zipCode.slice(0, 20) : null,
            city: p.cityName.slice(0, 100),
            country,
          }
        : null,
    timeZone: p.timeZone,
    updatedAt: p.createdAt.toISOString(),
  };
};

const toUnit = (u: typeof units.$inferSelect): Unit => ({
  id: u.id as Unit['id'],
  tenantId: u.tenantId as Unit['tenantId'],
  propertyId: u.propertyId as Unit['propertyId'],
  buildingId: (u.buildingId as Unit['buildingId']) ?? null,
  name: u.name.slice(0, 200),
  unitType: u.unitType.slice(0, 64),
  locationInBuilding: u.locationInBuilding ? u.locationInBuilding.slice(0, 200) : null,
  maxOccupancy: u.maxOccupancy,
  bedrooms: u.bedrooms,
  timeZone: u.timeZone,
});

const toReservation = (
  r: typeof reservations.$inferSelect,
  u: Pick<typeof units.$inferSelect, 'id' | 'propertyId' | 'buildingId'>,
): Reservation => ({
  id: r.id as Reservation['id'],
  tenantId: r.tenantId as Reservation['tenantId'],
  guestId: GuestIdSchema.safeParse(r.guestId).data ?? null,
  unitId: u.id as Reservation['unitId'],
  propertyId: u.propertyId as Reservation['propertyId'],
  buildingId: (u.buildingId as Reservation['buildingId']) ?? null,
  status: RESERVATION_STATUS[r.lifecycleState] ?? 'confirmed',
  checkIn: { date: r.arrivalDate, time: r.checkInTime, at: r.checkInAt.toISOString() },
  checkOut: { date: r.departureDate, time: r.checkOutTime, at: r.checkOutAt.toISOString() },
  timeZone: r.timeZone,
  channel: (r.channelName || 'direct').slice(0, 64),
  bookingReference: r.channelReservationId ? r.channelReservationId.slice(0, 100) : null,
  party: { adults: r.adults, children: r.children, infants: r.infants },
  language: LanguageTagSchema.safeParse(r.language).data ?? null,
  updatedAt: r.createdAt.toISOString(),
});

const localDatesBetween = (from: string, to: string): string[] => {
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    throw new ProblemError('validation_failed', 400, 'from must not be after to');
  }
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (days > 366) {
    throw new ProblemError('validation_failed', 400, 'Date range must be at most 366 days');
  }
  const out: string[] = [];
  for (let i = 0; i < days; i += 1) {
    out.push(new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
};

/**
 * v1 routes of the `context` module (x-module: context in docs/api/openapi.yaml).
 * Owner: W1 evidence (sources, provenance, relational reads). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const contextRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);

  r.get(
    '/sources/:sourceId',
    op('getSource'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { sourceId } = parseParams(req, z.object({ sourceId: SourceIdSchema }));
      return contractOf(EvidenceSourceSchema, await ops.contextService.getSource(ctx, sourceId));
    }),
  );

  r.get(
    '/cases/:caseId/evidence',
    op('listCaseEvidence'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery<{ kind?: EvidenceItem['kind'][]; q?: string }>(
        req,
        'listCaseEvidence',
      );
      const page = await ops.contextService.rankEvidence(
        ctx,
        { caseId },
        {
          ...(q.cursor ? { cursor: q.cursor } : {}),
          ...(q.limit ? { limit: q.limit } : {}),
        },
        {
          ...(q.kind ? { kinds: q.kind } : {}),
          ...(q.q ? { q: q.q } : {}),
        },
      );
      sendPage(res, EvidenceItemPageSchema, { ...page, data: [...page.data] });
    }),
  );

  r.get(
    '/properties',
    op('listProperties'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        layer?: Property['layer'];
        parentId?: string;
        q?: string;
      }>(req, 'listProperties');
      const conditions: SQL[] = [eq(properties.tenantId, ctx.tenantId)];
      if (q.layer) conditions.push(eq(properties.layer, q.layer));
      if (q.parentId) conditions.push(eq(properties.parentId, q.parentId));
      if (q.q) {
        const pattern = `%${escapeLike(q.q)}%`;
        conditions.push(
          sql`(${properties.name} ILIKE ${pattern} OR coalesce(${properties.fullAddress}, '') ILIKE ${pattern} OR coalesce(${properties.cityName}, '') ILIKE ${pattern} OR ${properties.idReference} ILIKE ${pattern})`,
        );
      }
      const rows = await deps.db
        .select()
        .from(properties)
        .where(and(...conditions))
        .orderBy(asc(properties.ordinal), asc(properties.id));
      sendPage(
        res,
        PropertyPageSchema,
        pageOfArray(rows.map(toProperty), q, [
          'properties',
          ctx.tenantId,
          q.layer ?? null,
          q.parentId ?? null,
          q.q ?? null,
        ]),
      );
    }),
  );

  r.get(
    '/properties/:propertyId',
    op('getProperty'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { propertyId } = parseParams(req, z.object({ propertyId: PropertyIdSchema }));
      const [prop] = await deps.db
        .select()
        .from(properties)
        .where(and(eq(properties.tenantId, ctx.tenantId), eq(properties.id, propertyId)))
        .limit(1);
      if (!prop) throw new ProblemError('not_found', 404, 'Property not found');

      const [children, unitRows] = await Promise.all([
        deps.db
          .select()
          .from(properties)
          .where(and(eq(properties.tenantId, ctx.tenantId), eq(properties.parentId, propertyId)))
          .orderBy(asc(properties.ordinal), asc(properties.id)),
        deps.db
          .select()
          .from(units)
          .where(
            and(
              eq(units.tenantId, ctx.tenantId),
              or(
                eq(units.buildingId, propertyId),
                eq(units.propertyId, propertyId),
                eq(units.cityId, propertyId),
              ),
            ),
          )
          .orderBy(asc(units.ordinal), asc(units.id)),
      ]);

      let openCaseCount = 0;
      if (ctx.scopes.includes('cases:read')) {
        const unitIdSet = new Set(unitRows.map((u) => u.id));
        const childPropertyIds = new Set(
          [prop, ...children].filter((p) => p.layer === 'property').map((p) => p.id),
        );
        const page = await ops.cases.operationsRows(ctx, {
          ...(prop.layer === 'building'
            ? { buildingId: propertyId }
            : prop.layer === 'property'
              ? { propertyId }
              : {}),
          states: OPEN_CASE_STATES,
          limit: 200,
        });
        openCaseCount =
          prop.layer === 'city'
            ? page.data.filter(
                (row) =>
                  (row.unit && unitIdSet.has(row.unit.id)) ||
                  (row.property && childPropertyIds.has(row.property.id)),
              ).length
            : page.data.length;
      }

      return contractOf(PropertyDetailSchema, {
        property: toProperty(prop),
        children: children.map(toProperty),
        units: unitRows.map(toUnit),
        openIncidents: [],
        openCaseCount,
      });
    }),
  );

  r.get(
    '/properties/:propertyId/occupancy',
    op('getPropertyOccupancy'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { propertyId } = parseParams(req, z.object({ propertyId: PropertyIdSchema }));
      const q = parseOperationQuery<{ from: string; to: string }>(req, 'getPropertyOccupancy');
      const dates = localDatesBetween(q.from, q.to);

      const [prop] = await deps.db
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.tenantId, ctx.tenantId), eq(properties.id, propertyId)))
        .limit(1);
      if (!prop) throw new ProblemError('not_found', 404, 'Property not found');

      const unitRows = await deps.db
        .select({ id: units.id, name: units.name })
        .from(units)
        .where(
          and(
            eq(units.tenantId, ctx.tenantId),
            or(
              eq(units.buildingId, propertyId),
              eq(units.propertyId, propertyId),
              eq(units.cityId, propertyId),
            ),
          ),
        )
        .orderBy(asc(units.ordinal), asc(units.id));

      const unitIds = unitRows.map((u) => u.id);
      const stays =
        unitIds.length > 0
          ? await deps.db
              .select({
                id: reservations.id,
                unitId: reservations.unitId,
                arrivalDate: reservations.arrivalDate,
                departureDate: reservations.departureDate,
                lifecycleState: reservations.lifecycleState,
              })
              .from(reservations)
              .where(
                and(
                  eq(reservations.tenantId, ctx.tenantId),
                  inArray(reservations.unitId, unitIds),
                  lte(reservations.arrivalDate, q.to),
                  gte(reservations.departureDate, q.from),
                ),
              )
              .orderBy(asc(reservations.arrivalDate), asc(reservations.id))
          : [];

      const activeStays = stays.filter(
        (s) => s.lifecycleState !== 'cancelled' && s.lifecycleState !== 'no_show',
      );
      const staysByUnit = new Map<string, typeof activeStays>();
      for (const s of activeStays) {
        const list = staysByUnit.get(s.unitId) ?? [];
        list.push(s);
        staysByUnit.set(s.unitId, list);
      }

      return contractOf(PropertyOccupancySchema, {
        propertyId,
        from: q.from,
        to: q.to,
        units: unitRows.map((u) => {
          const unitStays = staysByUnit.get(u.id) ?? [];
          return {
            unitId: u.id,
            name: u.name.slice(0, 200),
            days: dates.map((d) => {
              const arriving = unitStays.find((s) => s.arrivalDate === d);
              const departing = unitStays.find((s) => s.departureDate === d);
              const staying = unitStays.find((s) => s.arrivalDate < d && d < s.departureDate);
              if (arriving && departing) {
                return { date: d, status: 'turnover' as const, reservationId: arriving.id };
              }
              if (staying) {
                return { date: d, status: 'occupied' as const, reservationId: staying.id };
              }
              if (arriving) {
                return { date: d, status: 'arriving' as const, reservationId: arriving.id };
              }
              if (departing) {
                return { date: d, status: 'departing' as const, reservationId: departing.id };
              }
              return { date: d, status: 'free' as const, reservationId: null };
            }),
          };
        }),
      });
    }),
  );

  r.get(
    '/units/:unitId',
    op('getUnit'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { unitId } = parseParams(req, z.object({ unitId: UnitIdSchema }));
      const [unitRow] = await deps.db
        .select()
        .from(units)
        .where(and(eq(units.tenantId, ctx.tenantId), eq(units.id, unitId)))
        .limit(1);
      if (!unitRow) throw new ProblemError('not_found', 404, 'Unit not found');

      const [equipRows, stayRows] = await Promise.all([
        deps.db
          .select()
          .from(unitEquipment)
          .where(and(eq(unitEquipment.tenantId, ctx.tenantId), eq(unitEquipment.unitId, unitId)))
          .orderBy(asc(unitEquipment.ordinal), asc(unitEquipment.id)),
        deps.db
          .select()
          .from(reservations)
          .where(and(eq(reservations.tenantId, ctx.tenantId), eq(reservations.unitId, unitId)))
          .orderBy(asc(reservations.checkInAt), asc(reservations.id)),
      ]);

      const now = (deps.station?.demoClock() ?? deps.clock).now();
      const active = stayRows.filter(
        (s) => s.lifecycleState !== 'cancelled' && s.lifecycleState !== 'no_show',
      );
      const current =
        active.find(
          (s) => s.checkInAt.getTime() <= now.getTime() && now.getTime() < s.checkOutAt.getTime(),
        ) ?? null;
      const upcoming = active.filter((s) => s.checkInAt.getTime() > now.getTime());

      return contractOf(UnitDetailSchema, {
        unit: toUnit(unitRow),
        currentReservation: current ? toReservation(current, unitRow) : null,
        upcomingReservations: upcoming.map((s) => toReservation(s, unitRow)),
        equipment: equipRows.map((e) => ({
          ref: e.id.slice(0, 100),
          name: e.name.slice(0, 200),
          status: e.status as
            | 'operational'
            | 'out_of_order'
            | 'maintenance'
            | 'not_available'
            | 'to_be_replaced',
        })),
      });
    }),
  );

  r.get(
    '/reservations',
    op('listReservations'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        q?: string;
        propertyId?: string;
        unitId?: string;
        from?: string;
        to?: string;
      }>(req, 'listReservations');
      const conditions: SQL[] = [eq(reservations.tenantId, ctx.tenantId)];
      if (q.unitId) conditions.push(eq(reservations.unitId, q.unitId));
      if (q.propertyId) {
        const match = or(
          eq(units.propertyId, q.propertyId),
          eq(units.buildingId, q.propertyId),
          eq(units.cityId, q.propertyId),
        );
        if (match) conditions.push(match);
      }
      if (q.from) conditions.push(gte(reservations.departureDate, q.from));
      if (q.to) conditions.push(lte(reservations.arrivalDate, q.to));
      if (q.q) {
        const pattern = `%${escapeLike(q.q)}%`;
        conditions.push(
          sql`(${reservations.id} ILIKE ${pattern} OR coalesce(${reservations.channelReservationId}, '') ILIKE ${pattern} OR ${reservations.channelName} ILIKE ${pattern} OR ${units.name} ILIKE ${pattern} OR coalesce(${guests.fullName}, '') ILIKE ${pattern} OR coalesce(${guests.email}, '') ILIKE ${pattern})`,
        );
      }
      const rows = await deps.db
        .select({ r: reservations, u: units })
        .from(reservations)
        .innerJoin(
          units,
          and(eq(units.tenantId, reservations.tenantId), eq(units.id, reservations.unitId)),
        )
        .leftJoin(
          guests,
          and(eq(guests.tenantId, reservations.tenantId), eq(guests.id, reservations.guestId)),
        )
        .where(and(...conditions))
        .orderBy(desc(reservations.checkInAt), asc(reservations.id));

      sendPage(
        res,
        ReservationPageSchema,
        pageOfArray(
          rows.map(({ r: row, u }) => toReservation(row, u)),
          q,
          [
            'reservations',
            ctx.tenantId,
            q.q ?? null,
            q.propertyId ?? null,
            q.unitId ?? null,
            q.from ?? null,
            q.to ?? null,
          ],
        ),
      );
    }),
  );

  r.get(
    '/reservations/:reservationId',
    op('getReservation'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { reservationId } = parseParams(req, z.object({ reservationId: ReservationIdSchema }));
      const [found] = await deps.db
        .select({ r: reservations, u: units })
        .from(reservations)
        .innerJoin(
          units,
          and(eq(units.tenantId, reservations.tenantId), eq(units.id, reservations.unitId)),
        )
        .where(and(eq(reservations.tenantId, ctx.tenantId), eq(reservations.id, reservationId)))
        .limit(1);
      if (!found) throw new ProblemError('not_found', 404, 'Reservation not found');

      const [prop] = await deps.db
        .select()
        .from(properties)
        .where(and(eq(properties.tenantId, ctx.tenantId), eq(properties.id, found.u.propertyId)))
        .limit(1);

      let linkedCases: OperationsRow[] = [];
      if (ctx.scopes.includes('cases:read')) {
        const page = await ops.cases.operationsRows(ctx, {
          propertyId: found.u.propertyId,
          limit: 200,
        });
        linkedCases = page.data.filter(
          (row) => row.guest?.reservationId === reservationId || row.unit?.id === found.u.id,
        );
        const exactMatches = linkedCases.filter(
          (row) => row.guest?.reservationId === reservationId,
        );
        if (exactMatches.length > 0) {
          linkedCases = exactMatches;
        } else {
          // Verify against case snapshots when guest summary wasn't hydrated on the row.
          const verified: OperationsRow[] = [];
          for (const row of linkedCases) {
            try {
              const snap = await ops.cases.snapshot(ctx, row.caseId);
              if (snap.case.scope.reservationIds.includes(reservationId)) verified.push(row);
            } catch {
              // Skip cases not accessible.
            }
          }
          linkedCases = verified;
        }
      }

      return contractOf(ReservationDetailSchema, {
        reservation: toReservation(found.r, found.u),
        unit: toUnit(found.u),
        property: prop ? toProperty(prop) : null,
        cases: linkedCases,
      });
    }),
  );

  return r;
};
