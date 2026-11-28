import { describe, expect, it } from 'vitest';
import {
  bindNewTicket,
  intentFactCommands,
  mapIntent,
  newTicketOf,
} from '../../src/agent/intents.js';
import { validatePlannerOutput } from '../../src/agent/planner.js';
import { NEW_TICKET_REF } from '../../src/agent/proposal-kit.js';
import { ProposalSchema } from '../../src/domain/agent.js';
import { IntentKindSchema } from '../../src/domain/intent.js';
import { assessLateCheckout } from '../../src/jobs/cleaning-rules.js';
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

const DANIEL = 'rsv-198d6c3f0eda';
const HOFFMANN = 'rsv-20f03ee86992';

const stepKinds = (p: { steps: readonly { kind: string }[] }) => p.steps.map((s) => s.kind);
const firstAction = (p: { steps: readonly unknown[] }) =>
  p.steps.find(
    (
      s,
    ): s is {
      kind: 'propose_action';
      actionType: string;
      params: Record<string, unknown>;
      amountEur: number | null;
    } => typeof s === 'object' && s !== null && (s as { kind?: string }).kind === 'propose_action',
  );

describe('mapIntent: bots send intents, the core maps them to proposals', () => {
  it('maps every intent kind to a valid proposal without codes or personal data', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const input = await plannerInput(world);
    for (const kind of IntentKindSchema.options) {
      const details =
        kind === 'guest_requests_late_checkout' || kind === 'guest_requests_early_checkin'
          ? { requestedTime: '12:00' }
          : {};
      const r = mapIntent(intent(kind, ANNA, { ticketId: anna.id, details }), input);
      const p = must(r);
      expect(ProposalSchema.parse(p), kind).toEqual(p);
      expect(p.plannerId).toBe('rules@1');
      expect(p.trigger.kind).toBe('intent');
      expect(p.ticketId).toBe(anna.id);
      expect(p.reasons[0]?.code).toBe('intent');
      expectNoPersonalData(p, world.service.data);
      expectNoCodes(p, world.service.data);
    }
  });

  it('guest_requests_hotel: a free Arbio unit first, a hotel only if none', async () => {
    const world = await makeWorld(at('2026-11-29T12:00'));
    const repair = await openGuestRepair(world, { reservationId: ARJUN });
    // Sunday 12:00: the penthouse is empty since 10:00 → move there, hotel as the alternative.
    const sunday = must(
      mapIntent(
        intent('guest_requests_hotel', ARJUN, { ticketId: repair.id }),
        await plannerInput(world),
      ),
    );
    expect(firstAction(sunday)).toMatchObject({
      actionType: 'relocate_guest',
      params: { reservationId: ARJUN, toUnitId: TOP12, holdBeforeTelling: true },
    });
    expect(stepKinds(sunday)).toEqual(['propose_action', 'guest_message']);
    expect(sunday.alternatives.map((a) => a.id)).toEqual(['book_hotel']);
    expect(sunday.reasons.map((r) => r.code)).toContain('hold_before_telling');

    // Saturday: Anna's family of 3 in Berlin; no Arbio unit fits tonight → hotel.
    const sat = await makeWorld();
    const anna = await openAnna(sat);
    const hotel = must(
      mapIntent(
        intent('guest_requests_hotel', ANNA, { ticketId: anna.id, details: { nights: 2 } }),
        await plannerInput(sat),
      ),
    );
    expect(firstAction(hotel)).toMatchObject({
      actionType: 'book_hotel',
      params: { reservationId: ANNA, nights: 2 },
    });
    expect(hotel.reasons.map((r) => r.code)).toEqual(['intent', 'no_free_arbio_unit']);
  });

  it('guest_requests_late_checkout → approve_late_checkout with params; the latest fitting time when the requested one does not fit', async () => {
    const world = await makeWorld();
    const late = must(
      await world.service.openFromGuestCase(
        guestCase({
          reservationId: HOFFMANN,
          conversationId: 'conv-late',
          category: 'stay_change',
          title: 'Late check-out',
          vulnerableGuests: false,
        }),
        { source: 'bot', botId: 'bipo' },
      ),
    ).case;
    const input = await plannerInput(world, { now: at('2026-11-28T08:40') });
    const p = must(
      mapIntent(
        intent('guest_requests_late_checkout', HOFFMANN, {
          ticketId: late.id,
          details: { requestedTime: '13:00' },
        }),
        input,
      ),
    );
    const reservation = world.service.data.reservation(HOFFMANN);
    if (!reservation) throw new Error('missing');
    const a = assessLateCheckout({
      reservation,
      requestedCheckOutTime: '13:00',
      data: world.service.data,
      jobs: input.jobs,
      changes: [],
      config: input.config,
    });
    expect(a.fits).toBe(false);
    expect(firstAction(p)).toMatchObject({
      actionType: 'approve_late_checkout',
      params: { reservationId: HOFFMANN, newCheckOutTime: a.latestFittingCheckOutTime },
    });
    expect(p.alternatives[0]?.steps[0]).toMatchObject({ params: { newCheckOutTime: '13:00' } });
    const missing = mapIntent(
      intent('guest_requests_late_checkout', HOFFMANN, { ticketId: late.id }),
      input,
    );
    expect(missing.ok ? null : missing.error.code).toBe('VALIDATION_FAILED');
  });

  it('guest_needs_backup_access → release_backup_code with the reservation id only, never a code', async () => {
    const world = await makeWorld();
    const input = await plannerInput(world);
    const p = must(mapIntent(intent('guest_needs_backup_access', DANIEL), input));
    expect(stepKinds(p)).toEqual(['open_ticket', 'propose_action']);
    expect(firstAction(p)).toEqual({
      kind: 'propose_action',
      ticketId: NEW_TICKET_REF,
      actionType: 'release_backup_code',
      amountEur: null,
      params: { reservationId: DANIEL },
      reason: expect.stringContaining('never stored'),
    });
    expect(p.alternatives[0]?.steps[0]).toMatchObject({ actionType: 'remote_unlock' });
    // Studio 11: unit notes and knowledge disagree on the key box code (RULES.md D1).
    expect(p.reasons.map((r) => r.code)).toContain('conflicting_backup_codes');
    expectNoCodes(p, world.service.data);
    // Outside the booking window (arrives 2 Dec): no code, a call-back instead.
    const early = must(mapIntent(intent('guest_needs_backup_access', 'rsv-0a334b7e3d49'), input));
    expect(firstAction(early)).toBeUndefined();
    expect(early.reasons.map((r) => r.code)).toContain('outside_booking_window');
  });

  it('guest_requests_extension (S07): the flat is booked from 2 Dec and nothing is free until 7 Dec', async () => {
    const world = await makeWorld();
    const p = must(
      mapIntent(
        intent('guest_requests_extension', ARJUN, { details: { requestedDate: '2026-12-07' } }),
        await plannerInput(world),
      ),
    );
    expect(stepKinds(p)).toEqual(['open_ticket', 'open_subticket']);
    expect(p.steps[1]).toMatchObject({
      kind: 'open_subticket',
      subticket: {
        kind: 'contact_guest',
        owningTeam: 'guest_comm_de_at',
        description:
          'The flat is booked from 2 Dec and no unit is free until 7 Dec: tell the guest today (HOW_WE_WORK §3.1).',
      },
    });
    // One more night is free in Top 3? No: Laura arrives 2 Dec, Arjun leaves 30 Nov → 1 night is free.
    const oneNight = must(
      mapIntent(
        intent('guest_requests_extension', ARJUN, { details: { nights: 1 } }),
        await plannerInput(world),
      ),
    );
    expect(firstAction(oneNight)).toMatchObject({
      actionType: 'extend_stay',
      params: { reservationId: ARJUN, newDepartureDate: '2026-12-01' },
    });
  });

  it('guest_requests_compensation uses the impact, never the demand or a review threat', async () => {
    const world = await makeWorld();
    const anna = must(
      await world.service.openFromGuestCase(
        guestCase({
          impact: { nightsAffected: 1, severity: 'severe' },
          reviewThreat: true,
          demandedCompensation: { percentOfStay: 40 },
        }),
        { source: 'bot', botId: 'bipo' },
      ),
    ).case;
    const p = must(
      mapIntent(
        intent('guest_requests_compensation', ANNA, { ticketId: anna.id }),
        await plannerInput(world),
      ),
    );
    expect(firstAction(p)).toMatchObject({
      actionType: 'offer_compensation',
      amountEur: 118,
      params: { reservationId: ANNA, nights: 1, nightlyRate: 118, severity: 'severe' },
    });
  });

  it('typed errors: unknown reservation, unknown ticket, another guest’s ticket, missing ticket, bad shape', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const input = await plannerInput(world);
    const code = (r: ReturnType<typeof mapIntent>) => (r.ok ? 'ok' : r.error.code);
    expect(code(mapIntent(intent('guest_asks_question', 'rsv-000000000000'), input))).toBe(
      'UNKNOWN_RESERVATION',
    );
    expect(
      code(mapIntent(intent('guest_asks_question', ANNA, { ticketId: 'cas-nope' }), input)),
    ).toBe('UNKNOWN_TICKET');
    expect(
      code(mapIntent(intent('guest_asks_question', ARJUN, { ticketId: anna.id }), input)),
    ).toBe('RESERVATION_NOT_IN_CASE');
    expect(code(mapIntent(intent('guest_reports_fixed', ARJUN), input))).toBe('UNKNOWN_TICKET');
    const smuggled = { ...intent('guest_asks_question', ANNA), actionType: 'refund' };
    expect(code(mapIntent(smuggled as unknown as Parameters<typeof mapIntent>[0], input))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('a proposal for a new ticket: open_ticket first, then bound to the opened ticket', async () => {
    const world = await makeWorld();
    const p = must(mapIntent(intent('guest_asks_question', ARJUN), await plannerInput(world)));
    expect(p.ticketId).toBeNull();
    const open = newTicketOf(p);
    expect(open).toMatchObject({
      detector: 'intent',
      category: 'other',
      owningTeam: 'guest_comm_de_at',
    });
    if (!open) return;
    const opened = must(
      await world.service.openProactive(open, { source: 'bot', botId: 'bipo' }),
    ).case;
    const bound = bindNewTicket(p, opened.id);
    expect(validatePlannerOutput([bound]).ok).toBe(true);
    expect(bound.steps.every((s) => s.kind !== 'open_ticket' && s.ticketId === opened.id)).toBe(
      true,
    );
    const recorded = await run(world, {
      type: 'RecordProposal',
      caseId: opened.id,
      actor: { source: 'bot', botId: 'bipo' },
      proposal: bound,
    });
    expect(recorded.case.proposals).toHaveLength(1);
  });

  it('is deterministic for the same input and ids', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const i = intent('guest_requests_relocation', ANNA, { ticketId: anna.id });
    const a = mapIntent(i, await plannerInput(world, { ids: freshIds() }));
    const b = mapIntent(i, await plannerInput(world, { ids: freshIds() }));
    expect(a).toEqual(b);
  });
});

describe('intentFactCommands: what the guest said is a fact', () => {
  it('accepts a subticket identity belonging to the resolved root', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const added = await run(world, {
      type: 'OpenSubticket',
      caseId: anna.id,
      actor: { source: 'system' },
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'property_management_de',
        description: 'Repair',
      },
    });
    const child = added.case.subtickets[0];
    if (!child) throw new Error('Missing child');
    expect(
      must(
        intentFactCommands(
          intent('guest_reports_still_broken', ANNA, { ticketId: child.id }),
          added.case,
        ),
      )[0],
    ).toMatchObject({ type: 'GuestReportsStillBroken', caseId: anna.id });
    expect(
      intentFactCommands(
        intent('guest_reports_still_broken', ANNA, { ticketId: 'tsk-ffffffffffff' }),
        added.case,
      ),
    ).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TICKET' } });
  });

  it('still broken, fixed and move answers become guest commands by the bot', async () => {
    const world = await makeWorld();
    const anna = await openAnna(world);
    const proposed = await run(world, {
      type: 'ProposeAction',
      caseId: anna.id,
      actor: { source: 'bot', botId: 'bipo' },
      actionType: 'relocate_guest',
      params: { reservationId: ANNA },
      reason: 'Move',
    });
    const moveId = proposed.case.actions[0]?.id;
    const confirms = must(
      intentFactCommands(intent('guest_confirms_move', ANNA, { ticketId: anna.id }), proposed.case),
    );
    expect(confirms).toEqual([
      {
        type: 'GuestAnswers',
        caseId: anna.id,
        actor: { source: 'bot', botId: 'bipo' },
        reservationId: ANNA,
        answer: 'accepts',
        actionId: moveId,
      },
    ]);
    const broken = must(
      intentFactCommands(intent('guest_reports_still_broken', ANNA, { ticketId: anna.id }), anna),
    );
    expect(broken[0]).toMatchObject({
      type: 'GuestReportsStillBroken',
      text: 'Guest reports it is still broken (via chat).',
    });
    const fixed = must(
      intentFactCommands(intent('guest_reports_fixed', ANNA, { ticketId: anna.id }), anna),
    );
    const applied = must(
      await world.service.execute(fixed[0] as Parameters<typeof world.service.execute>[0]),
    );
    expect(applied.case.fix.confirmedBy).toBeNull();
    expect(applied.case.status).toBe('fix_reported');
    expect(applied.events.some((e) => e.type === 'FixConfirmed')).toBe(false);
    expect(must(intentFactCommands(intent('guest_asks_question', ANNA), anna))).toEqual([]);
    const other = intentFactCommands(intent('guest_reports_fixed', ARJUN), anna);
    expect(other.ok ? 'ok' : other.error.code).toBe('RESERVATION_NOT_IN_CASE');
  });
});
