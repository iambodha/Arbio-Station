import { describe, expect, it } from 'vitest';
import type { OccupancyChange } from '../../src/domain/priority.js';
import { assessPriority } from '../../src/priority/assess.js';
import {
  applyOccupancyChanges,
  reassessOnOccupancyChange,
  syntheticReservationId,
  validateOccupancyChange,
} from '../../src/priority/occupancy.js';
import { makeWorld, must, openAnna, run } from '../fixtures.js';
import { at, packData } from '../helpers.js';
import {
  ARJUN,
  expectNoPersonalData,
  HOFGARTEN,
  openGuestRepair,
  RHYS,
  TOP3,
  TOP7,
  TOP12,
} from './lane-b-fixtures.js';

const src = { file: 'situations.json' as const, id: 'S07 2026-11-28T14:20', note: null };
const NEW_ID = syntheticReservationId('S07 2026-11-28T14:20');

const newBooking = (
  overrides: Partial<{ unitId: string; arrival: string; departure: string }> = {},
) =>
  ({
    kind: 'new_booking',
    at: '2026-11-28T13:20:00.000Z',
    source: src,
    reservation: {
      resourceId: NEW_ID,
      unitId: overrides.unitId ?? TOP12,
      arrivalDate: overrides.arrival ?? '2026-11-29',
      departureDate: overrides.departure ?? '2026-12-02',
      checkInTime: '15:00',
      checkOutTime: '10:00',
      numberOfGuests: 2,
      channelName: 'airbnbOfficial',
      paymentState: 'paid',
      preferredLanguage: 'en',
    },
  }) satisfies OccupancyChange;

describe('applyOccupancyChanges: an overlay over the read-only pack', () => {
  it('a new booking answers every reservation query, with no personal data', async () => {
    const base = await packData();
    const data = applyOccupancyChanges(base, [newBooking()]);
    expect(syntheticReservationId('S07 2026-11-28T14:20')).toBe(NEW_ID);
    expect(NEW_ID).toMatch(/^rsv-[0-9a-f]{12}$/);
    const r = data.reservation(NEW_ID);
    expect(r).toMatchObject({
      unitResourceId: TOP12,
      lifecycleState: 'confirmed',
      paymentState: 'paid',
      guest: { firstName: '', lastName: '', fullName: '', composition: { numberOfGuests: 2 } },
    });
    expect(data.reservationsForUnit(TOP12).map((x) => x.resourceId)).toContain(NEW_ID);
    expect(
      data
        .reservationsOverlapping(TOP12, at('2026-11-29T12:00'), at('2026-11-30T12:00'))
        .map((x) => x.resourceId),
    ).toEqual([NEW_ID]);
    expect(data.arrivalsOn(TOP12, '2026-11-29').map((x) => x.resourceId)).toEqual([NEW_ID]);
    const stays = data.activeAndUpcoming(
      { buildingId: HOFGARTEN },
      at('2026-11-29T16:00'),
      at('2026-11-29T17:00'),
    );
    expect(stays.find((s) => s.reservation.resourceId === NEW_ID)?.relation).toBe('in_stay');
    // The pack itself is untouched.
    expect(base.reservation(NEW_ID)).toBeUndefined();
    expect(base.reservationsForUnit(TOP12).map((x) => x.resourceId)).not.toContain(NEW_ID);
    expectNoPersonalData(r, base);
  });

  it('cancellation, extension and relocation (split stay) change who sleeps where', async () => {
    const base = await packData();
    const cancelled = applyOccupancyChanges(base, [
      { kind: 'cancellation', at: '2026-11-28T09:00:00.000Z', source: src, reservationId: RHYS },
    ]);
    expect(cancelled.reservation(RHYS)?.lifecycleState).toBe('cancelled');
    expect(
      cancelled.reservationsOverlapping(TOP12, at('2026-11-28T12:00'), at('2026-11-28T13:00')),
    ).toEqual([]);

    const extended = applyOccupancyChanges(base, [
      {
        kind: 'extension',
        at: '2026-11-28T09:00:00.000Z',
        source: src,
        reservationId: ARJUN,
        newDepartureDate: '2026-12-07',
      },
    ]);
    expect(extended.reservation(ARJUN)?.departureDate).toBe('2026-12-07');
    expect(
      extended.reservationsOverlapping(TOP3, at('2026-12-03T12:00'), at('2026-12-03T13:00')).length,
    ).toBe(2);

    const moved = applyOccupancyChanges(base, [
      {
        kind: 'relocation',
        at: '2026-11-28T09:00:00.000Z',
        source: src,
        reservationId: ARJUN,
        toUnitId: TOP12,
        fromDate: '2026-11-29',
      },
    ]);
    expect(moved.reservation(ARJUN)).toMatchObject({
      unitResourceId: TOP3,
      departureDate: '2026-11-29',
    });
    const continuation = moved
      .reservationsForUnit(TOP12)
      .find((r) => r.arrivalDate === '2026-11-29' && r.departureDate === '2026-11-30');
    expect(continuation?.guest.fullName).toBe('');
    expect(continuation?.guest.composition.numberOfGuests).toBe(1);
  });

  it('invalid changes are typed errors and are skipped by the overlay', async () => {
    const base = await packData();
    const unknown = validateOccupancyChange(base, {
      kind: 'cancellation',
      at: '2026-11-28T09:00:00.000Z',
      source: src,
      reservationId: 'rsv-000000000000',
    });
    expect(unknown.ok ? null : unknown.error.code).toBe('UNKNOWN_RESERVATION');
    const bad = validateOccupancyChange(base, { kind: 'new_booking' });
    expect(bad.ok ? null : bad.error.code).toBe('VALIDATION_FAILED');
    const noUnit = validateOccupancyChange(base, newBooking({ unitId: 'unt-000000000000' }));
    expect(noUnit.ok ? null : noUnit.error.code).toBe('UNKNOWN_UNIT');
    const data = applyOccupancyChanges(base, [newBooking(), newBooking()]);
    expect(data.reservationsForUnit(TOP12).filter((r) => r.resourceId === NEW_ID)).toHaveLength(1);
  });
});

describe('reassessOnOccupancyChange', () => {
  it('the new booking takes the last free unit: urgent, PriorityChanged names the booking', async () => {
    const world = await makeWorld(at('2026-11-28T14:20'));
    const base = world.service.data;
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    const elsewhere = await openAnna(world); // Lindenhof: not affected by a Vienna booking
    // Before: the system applied the assessment with the free penthouse → low.
    const before = assessPriority(repair, base, at('2026-11-28T14:20'));
    expect(before.priority).toBe('low');
    await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: repair.id,
      actor: { source: 'system' },
      assessment: before,
    });
    const tickets = await world.service.list();

    const change = newBooking();
    const data = applyOccupancyChanges(base, [change]);
    const commands = reassessOnOccupancyChange({
      change,
      tickets,
      data,
      jobs: [],
      now: at('2026-11-28T14:20'),
    });
    expect(commands.map((c) => c.caseId)).toEqual([repair.id]);
    expect(commands.map((c) => c.caseId)).not.toContain(elsewhere.id);
    const cmd = commands[0];
    if (cmd?.type !== 'ApplyPriorityAssessment') throw new Error('expected an assessment');
    expect(cmd.actor).toEqual({ source: 'system' });
    expect(cmd.assessment.priority).toBe('urgent');
    expect(cmd.assessment.reasons[0]).toEqual({
      code: 'occupancy_new_booking',
      text: 'New booking for Hofgarten Penthouse from 29 Nov to 2 Dec (2 guests).',
      sources: [
        src,
        { file: 'reservations.json', id: NEW_ID, note: 'new booking (not in the snapshot)' },
      ],
    });

    const applied = must(await world.service.execute(cmd));
    expect(applied.case.priority).toBe('urgent');
    const changed = applied.events.find((e) => e.type === 'PriorityChanged');
    if (changed?.type !== 'PriorityChanged') throw new Error('no PriorityChanged');
    expect(changed.payload).toMatchObject({ from: 'low', to: 'urgent' });
    expect(changed.payload.reason).toBe(
      'Priority assessment: New booking for Hofgarten Penthouse from 29 Nov to 2 Dec (2 guests).',
    );
    expect(changed.payload.reasons[1]).toContain('No suitable free unit');
    expect(changed.source).toBe('system');
    expectNoPersonalData(changed, base);

    // Re-running on the same state changes nothing.
    expect(
      reassessOnOccupancyChange({
        change,
        tickets: await world.service.list(),
        data,
        jobs: [],
        now: at('2026-11-28T14:20'),
      }),
    ).toEqual([]);

    // The booking is cancelled again: the penthouse is free, the repair drops back to low.
    const cancel: OccupancyChange = {
      kind: 'cancellation',
      at: '2026-11-28T15:00:00.000Z',
      source: { file: 'event', id: 'cancel-1', note: null },
      reservationId: NEW_ID,
    };
    const back = reassessOnOccupancyChange({
      change: cancel,
      tickets: await world.service.list(),
      data: applyOccupancyChanges(base, [change, cancel]),
      jobs: [],
      now: at('2026-11-28T15:00'),
    });
    expect(back).toHaveLength(1);
    expect(back[0]?.type === 'ApplyPriorityAssessment' && back[0].assessment.priority).toBe('low');
    expect(back[0]?.type === 'ApplyPriorityAssessment' && back[0].assessment.reasons[0]?.code).toBe(
      'occupancy_cancellation',
    );
  });

  it('an extension of the guest in the broken flat can remove the relocation option', async () => {
    const world = await makeWorld();
    const base = world.service.data;
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: repair.id,
      actor: { source: 'system' },
      assessment: assessPriority(repair, base, at('2026-11-28T10:00')),
    });
    const change: OccupancyChange = {
      kind: 'extension',
      at: '2026-11-28T09:00:00.000Z',
      source: { file: 'situations.json', id: 'S07', note: 'asked to stay until 7 Dec' },
      reservationId: ARJUN,
      newDepartureDate: '2026-12-07',
    };
    const commands = reassessOnOccupancyChange({
      change,
      tickets: await world.service.list(),
      data: applyOccupancyChanges(base, [change]),
      jobs: [],
      now: at('2026-11-28T10:00'),
    });
    expect(commands).toHaveLength(1);
    const cmd = commands[0];
    expect(cmd?.type === 'ApplyPriorityAssessment' && cmd.assessment.priority).toBe('urgent');
    expect(cmd?.type === 'ApplyPriorityAssessment' && cmd.assessment.reasons[0]?.text).toBe(
      'Stay in Hofgarten Classic 3 extended until 7 Dec.',
    );
    // A cancellation in Top 7 (same building) re-checks Top 3: still low, so no command.
    const top7: OccupancyChange = {
      kind: 'cancellation',
      at: '2026-11-28T09:00:00.000Z',
      source: src,
      reservationId: 'rsv-a461f8854adb',
    };
    const unrelated = reassessOnOccupancyChange({
      change: top7,
      tickets: await world.service.list(),
      data: applyOccupancyChanges(base, [top7]),
      jobs: [],
      now: at('2026-11-28T10:00'),
    });
    expect(unrelated).toEqual([]);
    expect(base.unit(TOP7)).toBeDefined();
  });
});
