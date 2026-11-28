import { beforeAll, describe, expect, it } from 'vitest';
import { validatePlannerOutput } from '../../src/agent/planner.js';
import type { Case } from '../../src/domain/case.js';
import type { CaseEvent } from '../../src/domain/events.js';
import { replaySituations } from '../../src/simulation/harness.js';
import { makeWorld, type TestWorld } from '../fixtures.js';
import { expectNoPersonalData, RHYS, TOP3, TOP12 } from '../priority/lane-b-fixtures.js';
import {
  checkpointsS07,
  handlersS07,
  NEW_BOOKING_ID,
  NEW_BOOKING_KEY,
  type S07State,
  setupS07,
} from './s07.mapping.js';

const priorityChanges = (events: readonly CaseEvent[]) =>
  events.filter(
    (e): e is Extract<CaseEvent, { type: 'PriorityChanged' }> => e.type === 'PriorityChanged',
  );

describe('Scenario S07: a new booking takes the last free unit in Hofgarten', () => {
  let world: TestWorld;
  let s: S07State;

  beforeAll(async () => {
    world = await makeWorld();
    s = await setupS07(world);
    const report = await replaySituations({
      data: world.service.data,
      situationIds: ['S07'],
      clock: world.clock,
      handlers: handlersS07(world, s),
      checkpoints: checkpointsS07(world, s),
      // The 16:00 guest message starts with "If" but is a message, not a conditional event.
      enable: ['S07 2026-11-28T16:00'],
      tick: () => world.service.tickAll(),
    });
    expect(report.unmapped).toEqual([]);
    expect(report.handled.map((e) => e.key)).toContain(NEW_BOOKING_KEY);
  });

  it('before 14:20 the repair is low: Top 12 is free from Sunday, and a move is proposed', () => {
    const before = s.snapshots['14:15'] as Case;
    expect(before.refs.unitIds).toEqual([TOP3]);
    expect(before.priority).toBe('low');
    const proposal = before.proposals[0];
    expect(proposal?.plannerId).toBe('rules@1');
    expect(validatePlannerOutput(before.proposals).ok).toBe(true);
    const move = proposal?.steps.find((st) => st.kind === 'propose_action');
    expect(move).toMatchObject({
      actionType: 'relocate_guest',
      params: {
        toUnitId: TOP12,
        from: '2026-11-29T14:00:00.000Z',
        to: '2026-11-30T09:00:00.000Z',
        holdBeforeTelling: true,
        downgrade: false,
      },
    });
    // Hold before telling: the guest message comes after the move action.
    expect(proposal?.steps.map((st) => st.kind)).toEqual(['propose_action', 'guest_message']);
    expect(proposal?.reasons.map((r) => r.code)).toEqual([
      'free_unit_same_building',
      'hold_before_telling',
      'one_option',
      'no_downgrade',
      'severity',
      'guest_in_flat',
    ]);
    expect(proposal?.sources).toEqual(
      expect.arrayContaining([
        {
          file: 'reservations.json',
          id: RHYS,
          note: 'in Hofgarten Penthouse until Sun 29 Nov 10:00',
        },
        { file: 'cleaning_and_repairs.json', id: '31215138', note: 'departure cleaning' },
      ]),
    );
    expectNoPersonalData(before.proposals, world.service.data);
  });

  it('after 14:20 the repair is urgent and the reasons name the new booking', () => {
    const after = s.snapshots['14:25'] as Case;
    expect(after.priority).toBe('urgent');
    const [change] = priorityChanges(s.reassessEvents);
    expect(change?.source).toBe('system');
    expect(change?.payload).toMatchObject({ from: 'low', to: 'urgent' });
    expect(change?.payload.reason).toBe(
      'Priority assessment: New booking for Hofgarten Penthouse from 29 Nov to 2 Dec (2 guests).',
    );
    expect(change?.payload.reasons).toEqual([
      'New booking for Hofgarten Penthouse from 29 Nov to 2 Dec (2 guests).',
      'No suitable free unit in the same building or property for the rest of the stay (Hofgarten Family 7: booked 28 Nov–1 Dec; Hofgarten Penthouse: booked 26 Nov–29 Nov, 29 Nov–2 Dec): the repair is urgent because the guest is in the flat now.',
      'In the flat now: 1 guest, 2 nights left (check-out Mon 30 Nov 10:00).',
      'equipment in Hofgarten Classic 3 is a major problem (as reported).',
    ]);
    // The new booking is a synthetic record (no reservation id in the pack, no personal data).
    expect(s.data.reservation(NEW_BOOKING_ID)?.guest.fullName).toBe('');
    expect(world.service.data.reservation(NEW_BOOKING_ID)).toBeUndefined();
    expectNoPersonalData(s.reassessEvents, world.service.data);
  });

  it('the rule planner reacts to the same change: repair now, a move elsewhere only as an alternative', () => {
    const after = s.snapshots['14:25'] as Case;
    expect(after.proposals).toHaveLength(2);
    const repairNow = after.proposals[1];
    expect(repairNow?.trigger).toEqual({ kind: 'occupancy_change', ref: NEW_BOOKING_KEY });
    expect(repairNow?.title).toBe('Repair Hofgarten Classic 3 now: no free unit for a move');
    expect(repairNow?.steps.map((st) => st.kind)).toEqual(['open_subticket', 'guest_message']);
    expect(repairNow?.steps[0]).toMatchObject({
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'property_management_at',
        priority: 'urgent',
      },
    });
    expect(repairNow?.alternatives.map((a) => a.id)).toEqual(['book_hotel']);
    expect(validatePlannerOutput(after.proposals).ok).toBe(true);
    expectNoPersonalData(after.proposals, world.service.data);
  });

  it('the urgent repair gets a 5-minute response SLA and the stay-change case is untouched', async () => {
    const after = s.snapshots['14:25'] as Case;
    expect(after.dueAt).toBe('2026-11-28T13:25:00.000Z');
    const stay = (await world.service.get(s.stayId)) as Case;
    expect(stay.priority).toBe('medium');
    expect(stay.internalNotes).toHaveLength(3);
  });
});
