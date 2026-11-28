import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import { detectCleanerDayOff } from '../src/detectors/cleaner-day-off.js';
import { detectCleaningConflicts } from '../src/detectors/cleaning-conflict.js';
import { detectDoubleBookings } from '../src/detectors/double-booking.js';
import { detectOutOfOrderEquipment } from '../src/detectors/out-of-order.js';
import {
  assessLateCheckout,
  estimateCleaningDuration,
  planCleaningForReservationChange,
} from '../src/jobs/cleaning-rules.js';
import { jobFromRecord } from '../src/jobs/job.js';
import { executionProof } from './execution-proof.js';
import { bot, lena, makeWorld, must, run } from './fixtures.js';
import { at, packData, SNAPSHOT } from './helpers.js';

const jobsOf = async () => (await packData()).jobs().map(jobFromRecord);

describe('detector: double booking (paid + overlapping + same unit)', () => {
  it('finds exactly the Kanalblick 1.2 pair; the cancelled and unpaid bookings are ignored', async () => {
    const data = await packData();
    const found = detectDoubleBookings(data, SNAPSHOT, defaultConfig);
    expect(found.map((p) => p.affectedReservations.map((r) => r.reservationId))).toEqual([
      ['rsv-35d51096e409', 'rsv-e4c67947410e'],
    ]);
    expect(detectDoubleBookings(data, SNAPSHOT, defaultConfig)[0]?.dedupeKey).toBe(
      found[0]?.dedupeKey,
    );
  });

  it('opening it twice gives one case', async () => {
    const world = await makeWorld();
    const [p] = detectDoubleBookings(world.service.data, SNAPSHOT, defaultConfig);
    const a = must(await world.service.openProactive(p as NonNullable<typeof p>)).case;
    const b = must(await world.service.openProactive(p as NonNullable<typeof p>)).case;
    expect(b.id).toBe(a.id);
  });
});

describe('detector: cleaner assigned on a day off (people.json availability)', () => {
  it('flags Mirela on Tuesday, Ana and Olena on Wednesday, Dario on Thursday; not Dario on Saturday', async () => {
    const data = await packData();
    const found = detectCleanerDayOff({
      data,
      jobs: await jobsOf(),
      now: SNAPSHOT,
      config: defaultConfig,
    });
    const keys = found.map((p) => p.dedupeKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        'cleaner_day_off:31505322:Mirela Kovač',
        'cleaner_day_off:31495569:Ana Popescu',
        'cleaner_day_off:31598099:Olena Shevchenko',
        'cleaner_day_off:31328475:Dario Lukić',
      ]),
    );
    expect(keys).not.toContain('cleaner_day_off:31961140:Dario Lukić');
    const mirela = found.find((p) => p.dedupeKey.startsWith('cleaner_day_off:31505322'));
    expect(mirela).toMatchObject({
      owningTeam: 'property_management_at',
      affectedReservations: [],
      category: 'cleaning',
    });
    expect(mirela?.subtickets[0]).toMatchObject({
      kind: 'reassign_cleaner',
      externalParty: { kind: 'cleaning_partner', name: 'Sauber & Co Wien' },
    });
  });

  it('opens internal cases without a guest owner', async () => {
    const world = await makeWorld();
    const [p] = detectCleanerDayOff({
      data: world.service.data,
      jobs: world.plan.snapshot(),
      now: SNAPSHOT,
      config: defaultConfig,
    });
    const c = must(await world.service.openProactive(p as NonNullable<typeof p>)).case;
    expect(c.guestOwnerTeam).toBeNull();
  });
});

describe('detector: equipment out of order with a current or upcoming guest', () => {
  it('finds the Kanalblick Loft washing machine before Carlos arrives, and knows the auto-reply promised it', async () => {
    const data = await packData();
    const found = detectOutOfOrderEquipment({
      data,
      jobs: await jobsOf(),
      now: SNAPSHOT,
      config: defaultConfig,
    });
    expect(found).toHaveLength(1);
    const p = found[0];
    expect(p?.title).toContain('Washing machine');
    expect(p?.priority).toBe('high');
    expect(p?.affectedReservations.map((r) => [r.reservationId, r.relation])).toEqual([
      ['rsv-844fbcc19919', 'in_stay'],
      ['rsv-7d4f21c4d58c', 'arriving'],
    ]);
    expect(p?.subtickets.find((t) => t.kind === 'repair')?.jobId).toBe(31143390);
    expect(p?.subtickets.map((t) => t.kind)).toContain('update_guest_info');
    expect(p?.notes.join(' ')).toContain('Automatic reply told rsv-7d4f21c4d58c');
  });
});

describe('cleaning rules (HOW_WE_WORK §1 and §3)', () => {
  it('estimates cleaning duration per unit from past jobs (median), fallback 3 h', async () => {
    const jobs = await jobsOf();
    expect(
      estimateCleaningDuration('unt-7c8c5824772c', jobs, 'Europe/Vienna', defaultConfig),
    ).toEqual({
      minutes: 213,
      source: 'median_of_past_jobs',
      sampleSize: 4,
    });
    expect(
      estimateCleaningDuration('unt-unknown00000', jobs, 'Europe/Berlin', defaultConfig),
    ).toMatchObject({
      minutes: 180,
      source: 'fallback',
    });
  });

  it('a late check-out moves the cleaning time together with the check-out', async () => {
    const data = await packData();
    const steps = planCleaningForReservationChange(
      { kind: 'late_checkout', reservationId: 'rsv-03585cf0370c', newCheckOutTime: '13:00' },
      data,
      await jobsOf(),
    );
    expect(steps).toEqual([
      expect.objectContaining({
        op: 'reschedule',
        jobId: 31453191,
        scheduledDate: '2026-11-29',
        scheduledTime: '13:00',
      }),
    ]);
  });

  it('an extension moves the old departure cleaning, or removes it when booked as a new reservation', async () => {
    const data = await packData();
    const jobs = await jobsOf();
    expect(
      planCleaningForReservationChange(
        {
          kind: 'extension',
          reservationId: 'rsv-42e3c5922f83',
          newDepartureDate: '2026-12-07',
          newReservationId: null,
        },
        data,
        jobs,
      ),
    ).toEqual([
      expect.objectContaining({ op: 'reschedule', jobId: 31186268, scheduledDate: '2026-12-07' }),
    ]);
    expect(
      planCleaningForReservationChange(
        {
          kind: 'extension',
          reservationId: 'rsv-42e3c5922f83',
          newDepartureDate: '2026-12-07',
          newReservationId: 'rsv-aaaaaaaaaaaa',
        },
        data,
        jobs,
      ),
    ).toEqual([expect.objectContaining({ op: 'cancel', jobId: 31186268 })]);
  });

  it('without a next guest a late check-out always fits', async () => {
    const data = await packData();
    const reservation = data.reservation('rsv-03585cf0370c');
    const a = assessLateCheckout({
      reservation: reservation as NonNullable<typeof reservation>,
      requestedCheckOutTime: '14:00',
      data,
      jobs: await jobsOf(),
      changes: [],
      config: defaultConfig,
    });
    expect(a.fits).toBe(true);
    expect(a.nextArrival).toBeNull();
  });

  it('detects an old departure cleaning left in the plan after an extension (the known failure)', async () => {
    const data = await packData();
    const found = detectCleaningConflicts({
      data,
      jobs: await jobsOf(),
      changes: [
        {
          kind: 'extension',
          reservationId: 'rsv-42e3c5922f83',
          newDepartureDate: '2026-12-07',
          newReservationId: null,
        },
      ],
      now: SNAPSHOT,
      config: defaultConfig,
    });
    expect(found.map((p) => p.dedupeKey)).toContain('cleaning_conflict:during_stay:31186268');
  });

  it('through the service: executing an extension moves the job in the plan and records it on the case', async () => {
    const world = await makeWorld(at('2026-11-28T10:00:00'));
    const c = must(
      await world.service.openFromGuestCase(
        {
          schemaVersion: 1,
          extractionId: 'S07-1',
          conversationId: 'c-arjun',
          reservationId: 'rsv-42e3c5922f83',
          reportedAt: '2026-11-28T08:05:00+01:00',
          language: 'en',
          category: 'stay_change',
          title: 'Stay one more week',
          summary: 'Until Monday 7 December, invoice to company',
          suggestedPriority: 'medium',
          confidence: 0.9,
        },
        bot,
      ),
    ).case;
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'extend_stay',
      params: { reservationId: 'rsv-42e3c5922f83', newDepartureDate: '2026-12-07' },
      reason: 'Same flat is free',
    });
    await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: lena,
      actionId: p.case.actions[0]?.id ?? '',
    });
    const done = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(lena),
      caseId: c.id,
      actor: lena,
      actionId: p.case.actions[0]?.id ?? '',
    });
    expect(await world.plan.get(31186268)).toMatchObject({ scheduledDate: '2026-12-07' });
    expect(done.case.linkedJobIds).toContain(31186268);
    expect((await world.plan.history()).map((e) => e.type)).toEqual(['JobRescheduled']);
  });
});

describe('replacement search fits pets (NEEDS-lane-B §3)', () => {
  it('never offers a no-pets flat to a guest with a dog', async () => {
    const { findReplacementUnits } = await import('../src/relocation/replacement.js');
    const data = await packData();
    // Berger (rsv-a461f8854adb) travels with a dog; only Top 7 in the pack allows pets.
    const found = findReplacementUnits(data, {
      reservationId: 'rsv-a461f8854adb',
      from: at('2026-12-02T15:00:00'),
      to: at('2026-12-03T10:00:00'),
    });
    expect(found).toEqual([]);
    // Same night, a guest without pets (Hoffmann family, 4 people, no dog) does get candidates.
    const withoutPets = findReplacementUnits(data, {
      reservationId: 'rsv-20f03ee86992',
      from: at('2026-12-02T15:00:00'),
      to: at('2026-12-03T10:00:00'),
    });
    expect(withoutPets.length).toBeGreaterThan(0);
  });
});
