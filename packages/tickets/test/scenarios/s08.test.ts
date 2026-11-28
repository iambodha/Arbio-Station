/**
 * S08 · A new booking for Kanalblick 1.2. The detector finds the double booking on the
 * Saturday snapshot, days before either guest arrives. Mapping is inline (small scenario).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { detectDoubleBookings } from '../../src/detectors/double-booking.js';
import type { Case } from '../../src/domain/case.js';
import { closeBlockers } from '../../src/domain/status.js';
import { toGuestView } from '../../src/guest-view/project.js';
import { replaySituations, type SituationHandler } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, felix, lena, makeWorld, must, system, type TestWorld } from '../fixtures.js';

const ROBERT = 'rsv-e4c67947410e'; // Expedia, 3–6 Dec, booked 26 Nov 22:14
const MEI = 'rsv-35d51096e409'; // Airbnb, 4–7 Dec, booked 12 Nov
const LOFT = 'unt-01c572fed84c'; // Kanalblick Loft, same building

describe('Scenario S08: double booking found ahead of time', () => {
  let world: TestWorld;
  let opened: Case;
  let caseId: string;
  let robertViewBeforeNotice: ReturnType<typeof toGuestView>;
  let final: Case;
  let skipped: readonly string[];

  beforeAll(async () => {
    world = await makeWorld();
    const proposals = detectDoubleBookings(
      world.service.data,
      world.clock.now(),
      world.service.config,
    );
    expect(proposals).toHaveLength(1);
    opened = must(
      await world.service.openProactive(proposals[0] as NonNullable<(typeof proposals)[0]>),
    ).case;
    caseId = opened.id;
    robertViewBeforeNotice = toGuestView(opened, ROBERT, { data: world.service.data });
    const exec = async (input: Parameters<typeof world.service.execute>[0]) => {
      must(await world.service.execute(input));
    };

    // Saturday: Central Ops holds the loft for Robert; a move is one tap for Guest Communication (spec, RULES D11).
    await exec({ type: 'ChangeStatus', caseId, actor: felix, to: 'in_progress', reason: 'On it' });
    await exec({
      type: 'ProposeAction',
      caseId,
      actor: felix,
      actionType: 'relocate_guest',
      params: { reservationId: ROBERT, unitId: LOFT },
      reason: 'Hold Kanalblick Loft (same building, bigger) for the later booking',
    });
    const c = (await world.service.get(caseId)) as Case;
    const move = c.actions.find((a) => a.type === 'relocate_guest');
    await exec({ type: 'ApproveAction', caseId, actor: lena, actionId: move?.id ?? '' });
    await exec({
      type: 'ExecuteAction',
      proof: executionProof(felix),
      caseId,
      actor: felix,
      actionId: move?.id ?? '',
      result: 'Loft held for 3–6 Dec',
    });
    await exec({
      type: 'RecordGuestNotified',
      caseId,
      actor: lena,
      reservationId: ROBERT,
      kind: 'offer',
      channel: 'email',
    });
    await exec({
      type: 'ChangeStatus',
      caseId,
      actor: lena,
      to: 'waiting_on_guest',
      reason: 'Asked Robert whether he is happy to move',
    });

    const note =
      (text: string): SituationHandler =>
      async () =>
        exec({ type: 'AddInternalNote', caseId, actor: system, text });
    const report = await replaySituations({
      data: world.service.data,
      situationIds: ['S08'],
      clock: world.clock,
      tick: () => world.service.tickAll(),
      tickEveryMinutes: 30,
      handlers: {
        'S08 2026-11-30T09:00': async () => {
          await exec({
            type: 'AddInternalNote',
            caseId,
            actor: bot,
            text: 'Robert asks how to get the keys; he has not answered the move offer.',
          });
        },
        'S08 2026-12-01T10:00': async () => {
          await exec({
            type: 'AddInternalNote',
            caseId,
            actor: system,
            text: 'Automatic check-in message went to the Expedia guest for the OLD flat.',
          });
          await exec({
            type: 'OpenSubticket',
            caseId,
            actor: system,
            subticket: {
              kind: 'contact_guest',
              owningTeam: 'guest_comm_de_at',
              description:
                'A booking moved by hand stops the automatic messages: send the new check-in details by hand (HOW_WE_WORK §10).',
              priority: 'high',
            },
          });
        },
        'S08 2026-12-02T10:00': note(
          'Automatic check-in message sent to the guest arriving on 4 December.',
        ),
        'S08 2026-12-02T15:00': note(
          'Guest arriving 4 Dec asks to leave bags early (separate request).',
        ),
      },
    });
    skipped = report.skippedConditional.map((e) => e.key);
    final = (await world.service.get(caseId)) as Case;
  });

  it('finds the overlapping paid Expedia (3–6 Dec) and Airbnb (4–7 Dec) bookings at Kanalblick Work and Stay', () => {
    expect(opened.title).toContain('Kanalblick Work and Stay');
    expect(opened.refs.unitIds).toEqual(['unt-467bd4d4d64f']);
    expect(opened.refs.reservationIds.sort()).toEqual([ROBERT, MEI].sort());
    expect(opened.affectedReservations.map((r) => r.relation)).toEqual([
      'double_booked',
      'double_booked',
    ]);
  });

  it('goes to central_ops with high priority; Guest Communication stays guest owner; GX decides compensation', () => {
    expect(opened.owningTeam).toBe('central_ops');
    expect(opened.priority).toBe('high');
    expect(opened.guestOwnerTeam).toBe('guest_comm_de_at');
    expect(opened.subtickets.map((t) => [t.kind, t.owningTeam])).toEqual([
      ['fix_calendar', 'central_ops'],
      ['find_replacement_unit', 'central_ops'],
      ['contact_guest', 'guest_comm_de_at'],
      ['decide_compensation', 'guest_experience'],
      ['move_cleaning', 'central_ops'],
    ]);
    expect(opened.subtickets[1]?.description).toContain(
      'Kanalblick Loft (same building same type)',
    );
  });

  it('warns about the 48 h platform cancellation penalty for each booking', () => {
    expect(opened.warnings.map((w) => [w.code, w.ref, w.dueAt])).toEqual([
      ['platform_cancellation_penalty', ROBERT, '2026-12-01T14:00:00.000Z'],
      ['platform_cancellation_penalty', MEI, '2026-12-02T14:00:00.000Z'],
    ]);
  });

  it("neither guest's view reveals the other; nothing is shown before Guest Communication speaks", () => {
    expect(robertViewBeforeNotice).toBeNull();
    expect(toGuestView(final, MEI, { data: world.service.data })).toBeNull();
    const robert = toGuestView(final, ROBERT, { data: world.service.data });
    expect(robert?.headline).toBe(
      'There is a change to your booking that we need to discuss with you.',
    );
    expect(robert?.nextStep).toBe(
      'Please read our message and tell us if the proposal works for you.',
    );
    const text = JSON.stringify(robert);
    for (const s of ['Mei', 'Tanaka', MEI, 'Airbnb', 'Expedia', 'double', 'Kanalblick'])
      expect(text).not.toContain(s);
  });

  it('no answer is not a yes: the move is offered but the case does not close', () => {
    expect(final.status).toBe('waiting_on_guest');
    expect(closeBlockers(final)).toContain('guest_has_not_confirmed_the_move');
    expect(skipped).toEqual(['S08 2026-12-04T15:20']);
  });
});
