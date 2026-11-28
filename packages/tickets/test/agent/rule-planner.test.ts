import { describe, expect, it } from 'vitest';
import { checkProposals, guardPlanner } from '../../src/agent/guard.js';
import { mapIntent } from '../../src/agent/intents.js';
import { type Planner, validatePlannerOutput } from '../../src/agent/planner.js';
import { createRulePlanner } from '../../src/agent/rule-planner.js';
import type { Proposal } from '../../src/domain/agent.js';
import { GuestCaseInputSchema } from '../../src/domain/guest-case.js';
import { assessPriority } from '../../src/priority/assess.js';
import { applyOccupancyChanges, syntheticReservationId } from '../../src/priority/occupancy.js';
import { guestCase, makeWorld, must, openAnna, run } from '../fixtures.js';
import { at } from '../helpers.js';
import {
  ANNA,
  ARJUN,
  expectNoPersonalData,
  openGuestRepair,
  TOP12,
} from '../priority/lane-b-fixtures.js';
import { expectNoCodes, freshIds, intent, plannerInput } from './agent-fixtures.js';

const planner = createRulePlanner();
const actions = (p: Proposal) =>
  p.steps.flatMap((s) => (s.kind === 'propose_action' ? [s.actionType] : []));
const expectClean = (proposals: readonly Proposal[], data: Parameters<typeof expectNoCodes>[1]) => {
  expect(validatePlannerOutput(proposals).ok).toBe(true);
  expectNoPersonalData(proposals, data);
  expectNoCodes(proposals, data);
  for (const p of proposals) expect(p.plannerId).toBe('rules@1');
};

describe('rule planner (rules@1)', () => {
  it('intent trigger: the same proposal as mapIntent', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const i = intent('guest_requests_hotel', ANNA, { ticketId: anna.id });
    const out = await planner.plan(
      await plannerInput(world, { trigger: { kind: 'intent', intent: i }, ids: freshIds() }),
    );
    expect(out).toEqual([must(mapIntent(i, await plannerInput(world, { ids: freshIds() })))]);
    expectClean(out, world.service.data);
    const unknown = intent('guest_asks_question', 'rsv-000000000000');
    expect(
      await planner.plan(
        await plannerInput(world, { trigger: { kind: 'intent', intent: unknown } }),
      ),
    ).toEqual([]);
  });

  it('guest case: a repair with a free unit → move proposal; urgent repair without one → technician now, plus the requests', async () => {
    const world = await makeWorld();
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    const g = GuestCaseInputSchema.parse(
      guestCase({ reservationId: ARJUN, category: 'equipment' }),
    );
    const move = await planner.plan(
      await plannerInput(world, {
        trigger: { kind: 'guest_case', guestCase: g, ticketId: repair.id },
      }),
    );
    expect(move).toHaveLength(1);
    expect(move[0]?.trigger).toEqual({ kind: 'guest_case', ref: g.extractionId });
    expect(actions(move[0] as Proposal)).toEqual(['relocate_guest']);
    expect(move[0]?.steps[0]).toMatchObject({
      kind: 'set_priority',
      assessment: { priority: 'low' },
    });

    const anna = await openAnna(world, {
      guestRequests: [
        { kind: 'hotel', detail: 'tonight' },
        { kind: 'late_checkout', requestedTime: '13:00' },
      ],
    });
    const ga = GuestCaseInputSchema.parse(
      guestCase({
        guestRequests: [{ kind: 'hotel' }, { kind: 'late_checkout', requestedTime: '13:00' }],
      }),
    );
    const out = await planner.plan(
      await plannerInput(world, {
        trigger: { kind: 'guest_case', guestCase: ga, ticketId: anna.id },
      }),
    );
    expect(out.map((p) => p.title)).toEqual([
      'Repair Lindenhof Loft 31 now: no free unit for a move',
      'Guest asks for a hotel',
      'Guest asks for a late check-out',
    ]);
    expect(out[0]?.steps.find((s) => s.kind === 'open_subticket')).toMatchObject({
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'property_management_de',
        priority: 'urgent',
      },
    });
    expect(out[0]?.alternatives.map((a) => a.id)).toEqual(['book_hotel']);
    expect(out[1]?.reasons[0]?.code).toBe('guest_request');
    expectClean(out, world.service.data);
  });

  it('occupancy change (S07): the free unit is gone → an urgent technician proposal', async () => {
    const world = await makeWorld(at('2026-11-28T14:20'));
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: repair.id,
      actor: { source: 'system' },
      assessment: assessPriority(repair, world.service.data, world.clock.now()),
    });
    const change = {
      kind: 'new_booking' as const,
      at: '2026-11-28T13:20:00.000Z',
      source: { file: 'situations.json' as const, id: 'S07 2026-11-28T14:20', note: null },
      reservation: {
        resourceId: syntheticReservationId('S07 2026-11-28T14:20'),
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
    };
    const input = {
      ...(await plannerInput(world, { trigger: { kind: 'occupancy_change', change } })),
      data: applyOccupancyChanges(world.service.data, [change]),
    };
    const out = await planner.plan(input);
    expect(out).toHaveLength(1);
    expect(out[0]?.trigger).toEqual({ kind: 'occupancy_change', ref: 'S07 2026-11-28T14:20' });
    expect(out[0]?.steps.map((s) => s.kind)).toEqual([
      'set_priority',
      'open_subticket',
      'guest_message',
    ]);
    expect(out[0]?.steps[0]).toMatchObject({ assessment: { priority: 'urgent' } });
    expect(out[0]?.reasons[0]?.code).toBe('no_free_unit');
    expectClean(out, world.service.data);
  });

  it('external events: technician options → book_technician with the amount; fixed → ask the guest', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const base = {
      schemaVersion: 1 as const,
      occurredAt: '2026-11-28T10:30:00.000Z',
      ticketId: anna.id,
      party: { kind: 'technician' as const, name: 'Thermo Berlin' },
    };
    const options = await planner.plan(
      await plannerInput(world, {
        trigger: {
          kind: 'external_event',
          event: {
            ...base,
            eventId: 'ext-1',
            kind: 'technician_note',
            text: 'Can come at 13:00',
            outcome: {
              kind: 'visit_options',
              options: [
                { at: '2026-11-28T12:00:00.000Z', label: 'today 13:00', estimatedCostEur: 340 },
              ],
            },
          },
        },
      }),
    );
    expect(options[0]?.steps[0]).toMatchObject({
      kind: 'propose_action',
      actionType: 'book_technician',
      amountEur: 340,
      params: { visitAt: '2026-11-28T12:00:00.000Z' },
    });
    const fixed = await planner.plan(
      await plannerInput(world, {
        trigger: {
          kind: 'external_event',
          event: {
            ...base,
            eventId: 'ext-2',
            kind: 'technician_note',
            text: 'Done',
            outcome: { kind: 'fixed' },
          },
        },
      }),
    );
    expect(fixed[0]?.steps).toEqual([
      {
        kind: 'guest_message',
        ticketId: anna.id,
        reservationId: ANNA,
        templateKey: 'fixedConfirm',
        language: 'en',
      },
    ]);
    const noTicket = await planner.plan(
      await plannerInput(world, {
        trigger: {
          kind: 'external_event',
          event: { ...base, ticketId: undefined, eventId: 'ext-3', kind: 'email', text: 'hello' },
        },
      }),
    );
    expect(noTicket).toEqual([]);
  });

  it('detector sweep: proposes the tickets detectors find, once per dedupe key', async () => {
    const world = await makeWorld();
    const input = await plannerInput(world, { trigger: { kind: 'detector_sweep' } });
    const out = await planner.plan(input);
    const detectors = out.filter((p) => p.trigger.kind === 'detector');
    expect(detectors.length).toBeGreaterThan(0);
    for (const p of detectors) {
      expect(p.ticketId).toBeNull();
      expect(p.steps[0]?.kind).toBe('open_ticket');
    }
    const double = detectors.find(
      (p) =>
        p.steps[0]?.kind === 'open_ticket' && p.steps[0].proposal.detector === 'double_booking',
    );
    expect(double).toBeDefined();
    expectClean(out, world.service.data);
    // Once the ticket exists, the sweep does not propose it again.
    const first = detectors[0]?.steps[0];
    if (first?.kind !== 'open_ticket') throw new Error('expected open_ticket');
    must(await world.service.openProactive(first.proposal));
    const again = await planner.plan(
      await plannerInput(world, { trigger: { kind: 'detector_sweep' } }),
    );
    expect(again.some((p) => p.trigger.ref === first.proposal.dedupeKey)).toBe(false);
  });

  it('is deterministic', async () => {
    const world = await makeWorld();
    await openAnna(world);
    const a = await planner.plan(await plannerInput(world, { ids: freshIds() }));
    const b = await planner.plan(await plannerInput(world, { ids: freshIds() }));
    expect(a).toEqual(b);
  });
});

describe('LLM_PLANNER_SLOT guard: planner output is untrusted', () => {
  it('drops invalid or out-of-scope proposals and redacts free text', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const input = await plannerInput(world);
    const good = must(mapIntent(intent('guest_asks_question', ANNA, { ticketId: anna.id }), input));
    const raw: unknown[] = [
      { id: 'junk' },
      { ...good, id: 'pro-1', ticketId: 'cas-unknown' },
      {
        ...good,
        id: 'pro-2',
        steps: [
          {
            kind: 'guest_message',
            ticketId: anna.id,
            reservationId: ARJUN,
            templateKey: 'received',
            language: 'en',
          },
        ],
      },
      {
        ...good,
        id: 'pro-3',
        steps: [
          {
            kind: 'guest_message',
            ticketId: anna.id,
            reservationId: ANNA,
            templateKey: 'free_text',
            language: 'en',
          },
        ],
      },
      {
        ...good,
        id: 'pro-4',
        steps: [
          {
            kind: 'propose_action',
            ticketId: anna.id,
            actionType: 'refund',
            amountEur: 999,
            params: { reservationId: ARJUN },
            reason: 'x',
          },
        ],
      },
      { ...good, id: 'pro-5', summary: 'Key box code is 2580, call +49 170 1234567' },
    ];
    const report = checkProposals(raw, input);
    expect(report.accepted.map((p) => p.id)).toEqual(['pro-5']);
    expect(report.accepted[0]?.summary).toBe('Key box code is [code], call [phone]');
    expect(report.rejected.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    expect(report.rejected[2]?.reason).toBe('guest message to another guest');

    const llm: Planner = { id: 'llm:test', plan: async () => raw as Proposal[] };
    expect((await guardPlanner(llm).plan(input)).map((p) => p.id)).toEqual(['pro-5']);
    const broken: Planner = {
      id: 'llm:broken',
      plan: async () => {
        throw new Error('model timeout');
      },
    };
    expect(await guardPlanner(broken).plan(input)).toEqual([]);
    expect(checkProposals('not a list', input).rejected[0]?.reason).toBe(
      'planner output is not a list',
    );
  });
});
