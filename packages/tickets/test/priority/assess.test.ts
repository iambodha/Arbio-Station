import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../../src/config/index.js';
import { PriorityAssessmentSchema } from '../../src/domain/priority.js';
import { assessPriority } from '../../src/priority/assess.js';
import { applyOccupancyChanges, syntheticReservationId } from '../../src/priority/occupancy.js';
import { isRepair } from '../../src/priority/repair.js';
import { findRelocationOptions } from '../../src/relocation/window.js';
import { makeWorld } from '../fixtures.js';
import { at, packData } from '../helpers.js';
import {
  ANNA,
  ARJUN,
  BALCONY21,
  BERGER,
  expectNoPersonalData,
  GARDEN02,
  LINDENHOF_FRONT,
  openGuestRepair,
  openUnitRepair,
  RHYS,
  STUDIO11,
  TOP3,
  TOP7,
  TOP12,
} from './lane-b-fixtures.js';

const codes = (a: { reasons: readonly { code: string }[] }) => a.reasons.map((r) => r.code);

describe('assessPriority: building-aware priority', () => {
  it('a suitable free unit in the same building → low, one relocation candidate, §10 reasons', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    expect(isRepair(repair, defaultConfig)).toBe(true);
    const a = assessPriority(repair, data, at('2026-11-28T10:00'));
    expect(PriorityAssessmentSchema.parse(a)).toEqual(a);
    expect(a.priority).toBe('low');
    expect(a.previousPriority).toBe(repair.priority);
    // Top 12 is occupied on Saturday night (until Sun 10:00), free until Arjun leaves Mon 10:00.
    expect(a.relocation).toEqual({
      unitId: TOP12,
      name: 'Hofgarten Penthouse',
      tier: 'same_building_equal_or_better',
      from: '2026-11-29T14:00:00.000Z',
      to: '2026-11-30T09:00:00.000Z',
      downgrade: false,
      downgradeNote: null,
    });
    expect(codes(a)).toEqual([
      'free_unit_same_building',
      'hold_before_telling',
      'one_option',
      'no_downgrade',
      'severity',
      'guest_in_flat',
    ]);
    const free = a.reasons[0];
    expect(free?.text).toContain(
      'Hofgarten Penthouse (same building, equal or better) fits 1 guest',
    );
    expect(free?.text).toContain(
      'free from Sun 29 Nov 15:00 after the current stay ends Sun 29 Nov 10:00',
    );
    expect(free?.sources).toEqual(
      expect.arrayContaining([
        { file: 'units.json', id: TOP12, note: 'Hofgarten Penthouse' },
        {
          file: 'reservations.json',
          id: RHYS,
          note: 'in Hofgarten Penthouse until Sun 29 Nov 10:00',
        },
        { file: 'HOW_WE_WORK.md', id: '§10.3', note: 'replacement order' },
      ]),
    );
    expect(a.reasons[1]?.sources[0]).toMatchObject({ file: 'HOW_WE_WORK.md', id: '§10.4' });
    expect(a.reasons.find((r) => r.code === 'guest_in_flat')?.text).toBe(
      'In the flat now: 1 guest, 2 nights left (check-out Mon 30 Nov 10:00).',
    );
    expectNoPersonalData(a, data);
  });

  it('the replacement must become empty within relocationStartWithinHours (inclusive)', async () => {
    const world = await makeWorld(at('2026-11-28T09:00'));
    const data = world.service.data;
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    // Top 12 becomes empty Sun 10:00 Vienna: 25 h after 09:00, exactly 24 h after 10:00.
    expect(assessPriority(repair, data, at('2026-11-28T09:00')).priority).toBe('urgent');
    expect(assessPriority(repair, data, at('2026-11-28T09:59')).priority).toBe('urgent');
    expect(assessPriority(repair, data, at('2026-11-28T10:00')).priority).toBe('low');
    const wider = {
      ...defaultConfig,
      priority: { ...defaultConfig.priority, relocationStartWithinHours: 26 },
    };
    expect(assessPriority(repair, data, at('2026-11-28T09:00'), { config: wider }).priority).toBe(
      'low',
    );
  });

  it('no free unit and the guest is in the flat → urgent, naming every blocked unit', async () => {
    const world = await makeWorld();
    const base = world.service.data;
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    const bookingId = syntheticReservationId('test:top12');
    const data = applyOccupancyChanges(base, [
      {
        kind: 'new_booking',
        at: '2026-11-28T13:20:00.000Z',
        source: { file: 'situations.json', id: 'test', note: null },
        reservation: {
          resourceId: bookingId,
          unitId: TOP12,
          arrivalDate: '2026-11-29',
          departureDate: '2026-12-02',
          checkInTime: '15:00',
          checkOutTime: '10:00',
          numberOfGuests: 2,
          channelName: 'airbnbOfficial',
          paymentState: 'paid',
          preferredLanguage: 'en',
        },
      },
    ]);
    const a = assessPriority(repair, data, at('2026-11-28T14:20'));
    expect(a.priority).toBe('urgent');
    expect(a.relocation).toBeNull();
    expect(codes(a)).toEqual(['no_free_unit', 'guest_in_flat', 'severity']);
    expect(a.reasons[0]?.text).toBe(
      'No suitable free unit in the same building or property for the rest of the stay (Hofgarten Family 7: booked 28 Nov–1 Dec; Hofgarten Penthouse: booked 26 Nov–29 Nov, 29 Nov–2 Dec): the repair is urgent because the guest is in the flat now.',
    );
    expect(a.reasons[0]?.sources).toEqual(
      expect.arrayContaining([
        {
          file: 'reservations.json',
          id: bookingId,
          note: 'Hofgarten Penthouse 29 Nov–2 Dec, 2 guests',
        },
        {
          file: 'reservations.json',
          id: BERGER,
          note: 'Hofgarten Family 7 28 Nov–1 Dec, 3 guests',
        },
      ]),
    );
    expectNoPersonalData(a, data);
  });

  it('nobody in the flat and nobody arriving soon → the repair waits (major: low, severe: medium)', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const repair = await openUnitRepair(world, { unitId: TOP3 });
    // Mon 30 Nov 12:00: Arjun left at 10:00, the next guest arrives Wed 2 Dec.
    const a = assessPriority(repair, data, at('2026-11-30T12:00'));
    expect(a).toMatchObject({ priority: 'low', relocation: null });
    expect(codes(a)).toEqual(['flat_empty', 'severity']);
    const water = await openUnitRepair(world, { unitId: TOP3, category: 'water', title: 'Leak' });
    expect(assessPriority(water, data, at('2026-11-30T12:00')).priority).toBe('medium');
  });

  it('an arrival within arrivalSoonHours and no fitting free unit → high (pets and size count)', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const repair = await openUnitRepair(world, { unitId: TOP7 });
    // Sat 12:00: the previous guest left at 10:00; a family of 3 with a dog arrives at 15:00.
    const a = assessPriority(repair, data, at('2026-11-28T12:00'));
    expect(a.priority).toBe('high');
    expect(codes(a)).toEqual(['no_free_unit', 'arrival_within_24h', 'severity']);
    expect(a.reasons[0]?.text).toContain('Hofgarten Classic 3: smaller');
    expect(a.reasons[0]?.text).toContain('Hofgarten Penthouse: no pets');
    expect(a.reasons[1]?.sources[0]).toEqual({
      file: 'reservations.json',
      id: BERGER,
      note: 'next arrival',
    });
  });

  it('a free unit for the guest in the flat, but the next guest arrives within 24 h → high', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const repair = await openGuestRepair(world, {
      reservationId: ANNA,
      category: 'heating_hot_water',
      title: 'No heating',
      impact: { nightsAffected: 1, severity: 'severe' },
    });
    // Mon 30 Nov 16:00: Anna leaves Tue 11:00, the next guest arrives Tue 15:00 (23 h).
    const a = assessPriority(repair, data, at('2026-11-30T16:00'));
    expect(a.priority).toBe('high');
    expect(a.relocation).toMatchObject({ unitId: BALCONY21, tier: 'same_property' });
    expect(codes(a)[0]).toBe('arrival_within_24h');
    expect(codes(a)).toContain('free_unit_same_property');
    // A building with an open incident is never offered.
    const avoided = assessPriority(repair, data, at('2026-11-30T16:00'), {
      avoidBuildingIds: [LINDENHOF_FRONT],
    });
    expect(avoided.priority).toBe('urgent');
    expect(avoided.reasons[0]?.text).toContain('building has an open incident');
    // On Saturday Balcony 21 is still occupied until Sunday 11:00 (25 h): nothing is free.
    expect(assessPriority(repair, data, at('2026-11-28T10:00')).priority).toBe('urgent');
  });

  it('a smaller unit in the same property is offered with an honest downgrade note', async () => {
    const world = await makeWorld();
    const base = world.service.data;
    const repair = await openUnitRepair(world, { unitId: GARDEN02 });
    const couple = syntheticReservationId('test:garden-couple');
    const data = applyOccupancyChanges(base, [
      {
        kind: 'cancellation',
        at: '2026-11-28T09:00:00.000Z',
        source: { file: 'event', id: 'test', note: null },
        reservationId: 'rsv-02979f46a940',
      },
      {
        kind: 'new_booking',
        at: '2026-11-28T09:00:00.000Z',
        source: { file: 'event', id: 'test', note: null },
        reservation: {
          resourceId: couple,
          unitId: GARDEN02,
          arrivalDate: '2026-11-26',
          departureDate: '2026-12-02',
          checkInTime: '15:00',
          checkOutTime: '11:00',
          numberOfGuests: 2,
          channelName: 'direct',
          paymentState: 'paid',
          preferredLanguage: 'de',
        },
      },
    ]);
    const a = assessPriority(repair, data, at('2026-11-30T10:00'));
    expect(a.priority).toBe('low');
    expect(a.relocation).toMatchObject({
      unitId: BALCONY21,
      tier: 'same_property',
      from: '2026-11-30T09:00:00.000Z',
      downgrade: true,
      downgradeNote: '1 bedroom(s) instead of 2',
    });
    expect(a.reasons.find((r) => r.code === 'downgrade')?.text).toBe(
      'Downgrade, say it clearly: 1 bedroom(s) instead of 2.',
    );
  });

  it('nobody in the flat but a guest arriving: the window starts at their check-in', async () => {
    const world = await makeWorld();
    const repair = await openUnitRepair(world, { unitId: STUDIO11 });
    // Studio 11 is empty; 1 guest arrives Sat 15:00. Balcony 21 (same building) is empty from
    // Sun 11:00: within 24 h of the check-in, not of now.
    const a = assessPriority(repair, world.service.data, at('2026-11-28T10:00'));
    expect(a.priority).toBe('low');
    expect(a.relocation).toMatchObject({
      unitId: BALCONY21,
      tier: 'same_building_equal_or_better',
      from: '2026-11-29T14:00:00.000Z',
    });
    expect(codes(a)).toEqual([
      'free_unit_same_building',
      'hold_before_telling',
      'one_option',
      'no_downgrade',
      'severity',
      'arrival_within_24h',
    ]);
    expect(a.reasons[0]?.text).toContain('propose moving the arriving booking');
  });

  it('safety cases never go below their floor', async () => {
    const world = await makeWorld();
    const repair = await openGuestRepair(world, {
      reservationId: ARJUN,
      category: 'safety',
      title: 'Smoke detector beeps',
      impact: { nightsAffected: 1, severity: 'severe' },
    });
    const a = assessPriority(repair, world.service.data, at('2026-11-28T10:00'));
    expect(a.priority).toBe('urgent');
    expect(codes(a)[0]).toBe('safety_floor');
    expect(a.relocation?.unitId).toBe(TOP12);
  });

  it('non-repairs keep their priority: stay changes, minor problems, building incidents', async () => {
    const world = await makeWorld();
    const data = world.service.data;
    const stay = await openGuestRepair(world, {
      reservationId: ARJUN,
      category: 'stay_change',
      title: 'Stay one more week',
      impact: null,
    });
    const minor = await openGuestRepair(world, {
      reservationId: ARJUN,
      title: 'Kettle is slow',
      impact: { nightsAffected: 0, severity: 'minor' },
    });
    for (const t of [stay, minor]) {
      const a = assessPriority(t, data, at('2026-11-28T10:00'));
      expect(a.priority).toBe(t.priority);
      expect(codes(a)).toEqual(['not_a_repair']);
    }
  });

  it('is deterministic', async () => {
    const world = await makeWorld();
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    const now = at('2026-11-28T11:00');
    expect(assessPriority(repair, world.service.data, now)).toEqual(
      assessPriority(repair, world.service.data, now),
    );
  });
});

describe('findRelocationOptions', () => {
  it('orders by §10.3 tier, skips the guest itself and checks the whole window', async () => {
    const data = await packData();
    const arjun = data.reservation(ARJUN);
    if (!arjun) throw new Error('missing');
    const options = findRelocationOptions(data, {
      reservation: arjun,
      now: at('2026-11-28T10:00'),
      until: data.reservationTimes(arjun).checkOutAt,
      startWithinHours: 24,
    });
    expect(options.map((o) => o.candidate.unitId)).toEqual([TOP12]);
    expect(options[0]?.blockingReservationIds).toEqual([RHYS]);
    // Staying until 7 Dec, Top 12 is booked again from 5 Dec: nothing fits.
    expect(
      findRelocationOptions(data, {
        reservation: arjun,
        now: at('2026-11-28T10:00'),
        until: at('2026-12-07T10:00'),
        startWithinHours: 24,
      }),
    ).toEqual([]);
  });
});
