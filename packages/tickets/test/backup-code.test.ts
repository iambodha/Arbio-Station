import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/domain/common.js';
import type { CaseEvent } from '../src/domain/events.js';
import { expectNoCodes } from './agent/agent-fixtures.js';
import { executionProof } from './execution-proof.js';
import {
  lena,
  makeWorld,
  mustFail,
  openAnna,
  policyEvents,
  run,
  type TestWorld,
} from './fixtures.js';

const ANNA = 'rsv-3eeb36b503f1';
const SARAH = 'rsv-03585cf0370c';
/** Daniel, Lindenhof Studio 11: unit notes and knowledge disagree on the key box code. */
const DANIEL = 'rsv-198d6c3f0eda';

const guest = (reservationId: string): Actor => ({
  source: 'guest',
  reservationId,
  sessionId: `gst-${reservationId.slice(4, 10)}`,
});

const ofType = <T extends CaseEvent['type']>(events: readonly CaseEvent[], type: T) =>
  events.filter((e): e is Extract<CaseEvent, { type: T }> => e.type === type);

/** A release_backup_code action for the reservation, proposed and (by default) approved by GC. */
const approvedRelease = async (
  world: TestWorld,
  reservationId: string,
  options: { readonly approve?: boolean } = {},
) => {
  const c = await openAnna(world, {
    reservationId,
    ...(reservationId === ANNA ? {} : { conversationId: `conv-${reservationId}` }),
    category: 'access',
    title: 'Cannot get in',
  });
  const proposed = await run(world, {
    type: 'ProposeAction',
    caseId: c.id,
    actor: lena,
    actionType: 'release_backup_code',
    params: { reservationId },
    reason: 'The guest cannot get in',
  });
  const action = proposed.case.actions[0];
  if (!action) throw new Error('no action');
  if (options.approve !== false) {
    await run(world, { type: 'ApproveAction', caseId: c.id, actor: lena, actionId: action.id });
  }
  return { caseId: c.id, actionId: action.id };
};

describe('ReleaseBackupCode: a backup code only for the verified guest, in the booking window (Phase 4)', () => {
  it('releases to the verified guest: resource ids in the events, never the code', async () => {
    const world = await makeWorld();
    const { caseId, actionId } = await approvedRelease(world, ANNA);
    const r = await run(world, {
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(ANNA),
      actionId,
      channel: 'guest_app',
    });
    const released = ofType(r.events, 'AccessCodeReleased');
    const expected = world.service.data
      .accessCodesForReservation(ANNA)
      .map((c) => c.resourceId)
      .sort();
    expect(released.map((e) => e.payload.resourceRef)).toEqual(expected);
    expect(released[0]?.payload).toMatchObject({
      reservationId: ANNA,
      actionId,
      kind: 'smart_lock_code',
      channel: 'guest_app',
    });
    // The guest acted; the approving human is on every event.
    for (const e of [...released, ...ofType(r.events, 'ActionExecuted')]) {
      expect(e).toMatchObject({ source: 'guest', approvedBy: 'lena.hartmann' });
    }
    expect(r.case.actions[0]?.state).toBe('executed');
    expectNoCodes(await world.service.history(caseId), world.service.data);
    expectNoCodes(r.case, world.service.data);

    // Released once: a second request is an impossible command.
    const again = await world.service.execute({
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(ANNA),
      actionId,
      channel: 'guest_app',
    });
    expect(mustFail(again).code).toBe('ACTION_NOT_PENDING');
  });

  it('another guest never receives it (denial recorded, action stays approved)', async () => {
    const world = await makeWorld();
    const { caseId, actionId } = await approvedRelease(world, ANNA);
    const r = await run(world, {
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(SARAH),
      actionId,
      channel: 'guest_app',
    });
    expect(policyEvents(r.events)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ allowed: false, rule: 'not_the_verified_guest' }),
      }),
    ]);
    expect(ofType(r.events, 'AccessCodeReleased')).toEqual([]);
    expect(r.case.actions[0]?.state).toBe('approved');
  });

  it('staff, bots and the system cannot release it through ExecuteAction', async () => {
    const world = await makeWorld();
    const { caseId, actionId } = await approvedRelease(world, ANNA);
    const r = await run(world, {
      type: 'ExecuteAction',
      proof: executionProof(lena),
      caseId,
      actor: lena,
      actionId,
    });
    expect(policyEvents(r.events).map((e) => e.payload.rule)).toEqual([
      'release_only_to_verified_guest',
    ]);
    expect(r.case.actions[0]?.state).toBe('approved');
    const bot = await world.service.execute({
      type: 'ReleaseBackupCode',
      caseId,
      actor: { source: 'bot', botId: 'bipo' },
      actionId,
      channel: 'voice',
    });
    // A bot is not a guest: the command is refused for its source, nothing is released.
    expect(bot.ok ? ofType(bot.value.events, 'AccessCodeReleased') : []).toEqual([]);
    expect(bot.ok ? policyEvents(bot.value.events).map((e) => e.payload.allowed) : [false]).toEqual(
      [false],
    );
  });

  it('needs a person’s approval first', async () => {
    const world = await makeWorld();
    const { caseId, actionId } = await approvedRelease(world, ANNA, { approve: false });
    const r = await run(world, {
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(ANNA),
      actionId,
      channel: 'guest_app',
    });
    expect(policyEvents(r.events).map((e) => e.payload.rule)).toEqual(['needs_approval']);
  });

  it('only inside the booking window (not after check-out)', async () => {
    const world = await makeWorld();
    const { caseId, actionId } = await approvedRelease(world, ANNA);
    world.clock.set('2026-12-01T10:05:00.000Z'); // Anna checked out Tue 1 Dec 11:00 Berlin
    const r = await run(world, {
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(ANNA),
      actionId,
      channel: 'guest_app',
    });
    expect(policyEvents(r.events).map((e) => e.payload.rule)).toEqual(['outside_booking_window']);
    expect(ofType(r.events, 'AccessCodeReleased')).toEqual([]);
  });

  it('refused when the sources disagree on the backup code (Studio 11)', async () => {
    const world = await makeWorld('2026-11-28T22:40:00.000Z'); // Daniel arrives 23:40
    const { caseId, actionId } = await approvedRelease(world, DANIEL);
    const r = await run(world, {
      type: 'ReleaseBackupCode',
      caseId,
      actor: guest(DANIEL),
      actionId,
      channel: 'guest_app',
    });
    expect(policyEvents(r.events).map((e) => e.payload.rule)).toEqual([
      'backup_code_sources_disagree',
    ]);
    expect(ofType(r.events, 'AccessCodeReleased')).toEqual([]);
    expectNoCodes(r.events, world.service.data);
  });

  it('releases once per reservation, even when a duplicate approved action exists', async () => {
    const world = await makeWorld();
    const c = await openAnna(world, {
      reservationId: ANNA,
      category: 'access',
      title: 'Cannot get in',
    });
    const proposeAndApprove = async () => {
      const proposed = await run(world, {
        type: 'ProposeAction',
        caseId: c.id,
        actor: lena,
        actionType: 'release_backup_code',
        params: { reservationId: ANNA },
        reason: 'The guest cannot get in',
      });
      const action = proposed.case.actions.at(-1);
      if (!action) throw new Error('no action');
      await run(world, { type: 'ApproveAction', caseId: c.id, actor: lena, actionId: action.id });
      return action.id;
    };
    const first = await proposeAndApprove();
    const second = await proposeAndApprove();

    await run(world, {
      type: 'ReleaseBackupCode',
      caseId: c.id,
      actor: guest(ANNA),
      actionId: first,
      channel: 'guest_app',
    });
    const duplicate = await run(world, {
      type: 'ReleaseBackupCode',
      caseId: c.id,
      actor: guest(ANNA),
      actionId: second,
      channel: 'guest_app',
    });

    expect(policyEvents(duplicate.events).map((e) => e.payload.rule)).toEqual(['already_released']);
    expect(ofType(duplicate.events, 'AccessCodeReleased')).toEqual([]);
    expect(duplicate.case.actions.find((a) => a.id === second)?.state).toBe('approved');
  });
});
