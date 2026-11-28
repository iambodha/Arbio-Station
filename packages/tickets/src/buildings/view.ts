import { guestNamesOf, redactText } from '../agent/redact.js';
import { isActiveReservation } from '../data/in-memory.js';
import type { ReservationRecord } from '../data/schemas.js';
import type { ArbioDataSource } from '../data/source.js';
import {
  type BuildingUnitView,
  type BuildingView,
  BuildingViewSchema,
  type TicketSummary,
} from '../domain/building.js';
import type { Case } from '../domain/case.js';
import type { Priority } from '../domain/enums.js';
import { isTerminal } from '../domain/status.js';
import type { NextActor } from '../domain/tree.js';
import { addDays, iso, toLocal } from '../shared/time.js';

export interface BuildingViewInput {
  readonly data: ArbioDataSource;
  readonly tickets: readonly Case[];
  readonly now: Date;
}

/**
 * The pack has no building names. A building is named after its property, plus the label the
 * units give it ("Front building, 1st floor" → "Lindenhof front building") when there is one.
 */
export const buildingName = (data: ArbioDataSource, buildingId: string): string | null => {
  const units = data.unitsInBuilding(buildingId);
  const first = units[0];
  const resolved = first ? data.resolveUnit(first.resourceId) : undefined;
  if (!resolved) return null;
  const propertyName = resolved.property.profile?.name ?? resolved.property.idReference;
  const label = units
    .map((u) => u.profile.locationInBuilding?.split(',')[0]?.trim() ?? '')
    .find((l) => /building/i.test(l));
  return label ? `${propertyName} ${label.toLowerCase()}` : propertyName;
};

const byDue = (
  a: { dueAt: string | null; id: string },
  b: { dueAt: string | null; id: string },
) => {
  if (a.dueAt !== b.dueAt) {
    if (a.dueAt === null) return 1;
    if (b.dueAt === null) return -1;
    return a.dueAt.localeCompare(b.dueAt);
  }
  return a.id.localeCompare(b.id);
};

const occupantOn = (
  reservations: readonly ReservationRecord[],
  date: string,
): ReservationRecord | undefined =>
  reservations.find((r) => r.arrivalDate <= date && date < r.departureDate);

const ticketInBuilding = (t: Case, buildingId: string, unitIds: ReadonlySet<string>) =>
  t.refs.buildingId === buildingId || t.refs.unitIds.some((u) => unitIds.has(u));

/**
 * Buildings are first-class: units, occupancy now and for the next 7 nights, free units, open
 * tickets by priority and who must act next. Reservation ids only: no guest names.
 * Open tickets are root tickets (incidents and cases); their subtickets show up through
 * nextActor, which points into the tree.
 */
export const buildBuildingView = (
  buildingId: string,
  input: BuildingViewInput,
): BuildingView | null => {
  const { data, tickets, now } = input;
  const building = data.layer(buildingId);
  const units = [...data.unitsInBuilding(buildingId)].sort((a, b) =>
    a.profile.name.localeCompare(b.profile.name),
  );
  const first = units[0];
  const resolved = first ? data.resolveUnit(first.resourceId) : undefined;
  const name = buildingName(data, buildingId);
  if (building?.layer !== 'building' || !resolved || !name) return null;
  const tz = resolved.timeZone;
  const today = toLocal(now, tz).date;
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const unitIds = new Set(units.map((u) => u.resourceId));
  const open = tickets
    .filter((t) => !isTerminal(t.status) && ticketInBuilding(t, buildingId, unitIds))
    .sort(byDue);

  const unitViews: BuildingUnitView[] = units.map((unit) => {
    const reservations = data
      .reservationsForUnit(unit.resourceId)
      .filter(isActiveReservation)
      .map((r) => ({ r, t: data.reservationTimes(r) }));
    const current = reservations.find(
      ({ t }) => t.checkInAt.getTime() <= now.getTime() && now.getTime() < t.checkOutAt.getTime(),
    );
    const next = reservations
      .filter(({ t }) => t.checkInAt.getTime() > now.getTime())
      .sort((a, b) => a.t.checkInAt.getTime() - b.t.checkInAt.getTime())[0];
    const records = reservations.map(({ r }) => r);
    return {
      unitId: unit.resourceId,
      name: unit.profile.name,
      occupiedNow: current !== undefined,
      currentReservationId: current?.r.resourceId ?? null,
      nextArrival: next
        ? { reservationId: next.r.resourceId, checkInAt: iso(next.t.checkInAt) }
        : null,
      next7Days: days.map((date) => {
        const occupant = occupantOn(records, date);
        return {
          date,
          occupied: occupant !== undefined,
          reservationId: occupant?.resourceId ?? null,
        };
      }),
      freeNow: current === undefined,
      openTicketIds: open.filter((t) => t.refs.unitIds.includes(unit.resourceId)).map((t) => t.id),
    };
  });

  const summary = (t: Case): TicketSummary => {
    const names = guestNamesOf(data, t.refs.reservationIds);
    return {
      id: t.id,
      ticketKind: t.ticketKind,
      title: redactText(t.title, names),
      priority: t.priority,
      priorityReasons: (t.priorityReasons ?? []).map((r) => redactText(r, names)),
      status: t.status,
      owningTeam: t.owningTeam,
      assignee: t.assignee,
      dueAt: t.dueAt,
      nextActor: { ...t.nextActor, reason: redactText(t.nextActor.reason, names) },
      unitIds: [...t.refs.unitIds],
    };
  };
  const byPriority = (p: Priority) => open.filter((t) => t.priority === p).map(summary);

  const groups = new Map<string, { actor: NextActor; ticketIds: string[] }>();
  for (const t of open) {
    const a = t.nextActor;
    const key = `${a.kind}:${a.id}`;
    const group = groups.get(key);
    if (group) {
      group.ticketIds.push(t.id);
      continue;
    }
    groups.set(key, {
      // open is sorted by due time, so the first ticket is the most urgent one for this actor.
      actor: { kind: a.kind, id: a.id, team: a.team, reason: '', dueAt: a.dueAt, ticketId: t.id },
      ticketIds: [t.id],
    });
  }
  const nextActors = [...groups.values()].map((g) => ({
    actor: {
      ...g.actor,
      reason: `${g.ticketIds.length} open ticket${g.ticketIds.length === 1 ? '' : 's'} waiting`,
    },
    ticketIds: g.ticketIds,
  }));

  return BuildingViewSchema.parse({
    buildingId,
    name,
    propertyId: resolved.property.resourceId,
    propertyName: resolved.property.profile?.name ?? resolved.property.idReference,
    city: resolved.cityName,
    units: unitViews,
    occupancy: {
      totalUnits: unitViews.length,
      occupiedNow: unitViews.filter((u) => u.occupiedNow).length,
      next7Days: days.map((date, i) => {
        const occupied = unitViews.filter((u) => u.next7Days[i]?.occupied).length;
        return { date, occupied, free: unitViews.length - occupied };
      }),
    },
    freeUnitIdsNow: unitViews.filter((u) => u.freeNow).map((u) => u.unitId),
    openTickets: {
      urgent: byPriority('urgent'),
      high: byPriority('high'),
      medium: byPriority('medium'),
      low: byPriority('low'),
    },
    nextActors,
    generatedAt: iso(now),
  });
};

/** Every building with units, Berlin before Vienna, then by name. */
export const listBuildingViews = (input: BuildingViewInput): readonly BuildingView[] => {
  const ids = [
    ...new Set(
      input.data
        .units()
        .map((u) => input.data.buildingIdOf(u.resourceId))
        .filter((id): id is string => id !== undefined),
    ),
  ];
  return ids
    .map((id) => buildBuildingView(id, input))
    .filter((v): v is BuildingView => v !== null)
    .sort((a, b) => a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
};
