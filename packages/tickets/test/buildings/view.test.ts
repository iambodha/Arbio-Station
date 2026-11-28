import { describe, expect, it } from 'vitest';
import { redactText } from '../../src/agent/redact.js';
import { buildBuildingView, buildingName, listBuildingViews } from '../../src/buildings/view.js';
import { BuildingViewSchema } from '../../src/domain/building.js';
import { makeWorld, openAnna } from '../fixtures.js';
import { SNAPSHOT } from '../helpers.js';
import {
  BALCONY21,
  expectNoPersonalData,
  HOFGARTEN,
  LINDENHOF_BACK,
  LINDENHOF_FRONT,
  openGuestRepair,
  openUnitRepair,
  STUDIO11,
  TOP7,
} from '../priority/lane-b-fixtures.js';

const BALCONY_GUEST = 'rsv-03585cf0370c';
const DANIEL = 'rsv-198d6c3f0eda';

describe('building view', () => {
  it('Lindenhof front building: units, occupancy now and 7 nights, free units, tickets, next actors', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const balcony = await openGuestRepair(world, {
      reservationId: BALCONY_GUEST,
      title: 'Fridge is not cooling',
      suggestedPriority: 'high',
    });
    const studio = await openUnitRepair(world, { unitId: STUDIO11, title: 'Lock battery check' });
    const anna = await openAnna(world); // back building: not in this view

    const view = buildBuildingView(LINDENHOF_FRONT, {
      data,
      tickets: await world.service.list(),
      now: SNAPSHOT,
    });
    expect(view).not.toBeNull();
    if (!view) return;
    expect(BuildingViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      name: 'Lindenhof front building',
      propertyId: 'prp-0efd576848a5',
      propertyName: 'Lindenhof',
      city: 'Berlin',
      freeUnitIdsNow: [STUDIO11],
      generatedAt: SNAPSHOT.toISOString(),
    });
    expect(view.units.map((u) => [u.name, u.occupiedNow, u.currentReservationId])).toEqual([
      ['Lindenhof Balcony 21', true, BALCONY_GUEST],
      ['Lindenhof Studio 11', false, null],
    ]);
    const studioView = view.units.find((u) => u.unitId === STUDIO11);
    expect(studioView?.nextArrival).toEqual({
      reservationId: DANIEL,
      checkInAt: '2026-11-28T14:00:00.000Z',
    });
    expect(studioView?.next7Days.map((d) => d.occupied)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
    const balconyView = view.units.find((u) => u.unitId === BALCONY21);
    expect(balconyView?.next7Days.map((d) => d.occupied)).toEqual([
      true,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(balconyView?.openTicketIds).toEqual([balcony.id]);
    expect(view.occupancy).toEqual({
      totalUnits: 2,
      occupiedNow: 1,
      next7Days: [
        { date: '2026-11-28', occupied: 2, free: 0 },
        { date: '2026-11-29', occupied: 1, free: 1 },
        { date: '2026-11-30', occupied: 1, free: 1 },
        { date: '2026-12-01', occupied: 1, free: 1 },
        { date: '2026-12-02', occupied: 1, free: 1 },
        { date: '2026-12-03', occupied: 2, free: 0 },
        { date: '2026-12-04', occupied: 1, free: 1 },
      ],
    });
    expect(view.openTickets.high.map((t) => t.id)).toEqual([balcony.id]);
    expect(view.openTickets.medium.map((t) => t.id)).toEqual([studio.id]);
    const all = Object.values(view.openTickets)
      .flat()
      .map((t) => t.id);
    expect(all).not.toContain(anna.id);
    expect(view.nextActors).toEqual([
      {
        actor: expect.objectContaining({
          kind: 'team',
          id: 'guest_comm_de_at',
          reason: '1 open ticket waiting',
          ticketId: balcony.id,
        }),
        ticketIds: [balcony.id],
      },
      {
        actor: expect.objectContaining({ kind: 'team', id: 'property_management_de' }),
        ticketIds: [studio.id],
      },
    ]);
    expectNoPersonalData(view, data);
  });

  it('every building has a view; names come from the property and the unit labels', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const views = listBuildingViews({ data, tickets: [], now: SNAPSHOT });
    expect(views.map((v) => [v.city, v.name])).toEqual([
      ['Berlin', 'Kanalblick'],
      ['Berlin', 'Lindenhof back building'],
      ['Berlin', 'Lindenhof front building'],
      ['Wien', 'Hofgarten Residenz'],
      ['Wien', 'Stadtbahnbogen'],
    ]);
    expect(buildingName(data, LINDENHOF_BACK)).toBe('Lindenhof back building');
    const hofgarten = views.find((v) => v.buildingId === HOFGARTEN);
    // Sat 10:00: the Top 7 guests check out at 10:00; Top 3 and Top 12 are occupied.
    expect(hofgarten?.freeUnitIdsNow).toEqual([TOP7]);
    expect(buildBuildingView('bld-000000000000', { data, tickets: [], now: SNAPSHOT })).toBeNull();
    expect(buildBuildingView('prp-0efd576848a5', { data, tickets: [], now: SNAPSHOT })).toBeNull();
    for (const v of views) expectNoPersonalData(v, data);
  });

  it('redacts guest names, e-mails, phone numbers and codes from free text', () => {
    expect(
      redactText('Call Anna Schmidt at +49 170 1234567 or anna@example.com, key box 2580, 4471#', [
        'Anna Schmidt',
        'Anna',
      ]),
    ).toBe('Call the guest at [phone] or [email], key box [code], [code]');
    expect(redactText('Arrives 2026-11-28 at 15:00, 121 EUR')).toBe(
      'Arrives 2026-11-28 at 15:00, 121 EUR',
    );
  });
});
