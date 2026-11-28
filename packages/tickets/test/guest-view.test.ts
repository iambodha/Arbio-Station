import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import { detectLowLockBatteries } from '../src/detectors/lock-battery.js';
import { toGuestView } from '../src/guest-view/project.js';
import { bot, guestCase, makeWorld, must, openAnna, run, sophie } from './fixtures.js';
import { packData } from './helpers.js';

describe('guest view (projection)', () => {
  it('never shows internal notes, costs, staff names or owner info', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    await run(world, {
      type: 'AddInternalNote',
      caseId: c.id,
      actor: sophie,
      text: 'SECRET: owner Frau Weiß refuses, Kowalczyk quote 4380',
    });
    const p = await run(world, {
      type: 'ProposeAction',
      caseId: c.id,
      actor: bot,
      actionType: 'book_technician',
      amountEur: 340,
      params: {},
      reason: 'Kowalczyk today',
    });
    await run(world, {
      type: 'ApproveAction',
      caseId: c.id,
      actor: sophie,
      actionId: p.case.actions[0]?.id ?? '',
    });
    await run(world, {
      type: 'RequestOwnerConsent',
      caseId: c.id,
      actor: sophie,
      actionId: p.case.actions[0]?.id ?? '',
      purpose: 'repair',
      channel: 'email',
    });
    const state = await world.service.get(c.id);
    const view = state
      ? toGuestView(state, 'rsv-3eeb36b503f1', { data: world.service.data })
      : null;
    expect(view).not.toBeNull();
    const text = JSON.stringify(view);
    for (const forbidden of [
      'SECRET',
      'Weiß',
      'Kowalczyk',
      '4380',
      '340',
      'EUR',
      'Sophie',
      'sophie',
      'owner',
      'Lindenhof Grundbesitz',
      'property_management',
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(view?.headline).toContain('heating and hot water');
    expect(view?.tips).toEqual([
      'There is an electric heater in the hallway cupboard you can use in the meantime.',
    ]);
  });

  it("uses the guest's preferred language when a template exists (de), else English", async () => {
    const world = await makeWorld();
    const smoke = must(
      await world.service.openFromGuestCase(
        guestCase({
          reservationId: 'rsv-20f03ee86992',
          conversationId: 'be5d2c5a-1e5b-41fc-acc8-6c0e6b1fb948',
          category: 'safety',
          title: 'Rauchmelder piept',
          language: 'de',
          vulnerableGuests: true,
        }),
        bot,
      ),
    ).case;
    const view = toGuestView(smoke, 'rsv-20f03ee86992', { data: world.service.data });
    expect(view?.language).toBe('de');
    expect(view?.headline).toBe(
      'Wir haben Ihre Nachricht zum Thema Rauchmelder erhalten und kümmern uns darum.',
    );
    expect(view?.tips[0]).toContain('von der Deckenhalterung abdrehen');
    // Italian guest (Laura, rsv-0a334b7e3d49) falls back to English
    const italian = must(
      await world.service.openFromGuestCase(
        guestCase({
          reservationId: 'rsv-0a334b7e3d49',
          conversationId: 'c-it',
          category: 'item_request',
          title: 'Travel cot',
          vulnerableGuests: false,
        }),
        bot,
      ),
    ).case;
    expect(toGuestView(italian, 'rsv-0a334b7e3d49', { data: world.service.data })?.language).toBe(
      'en',
    );
  });

  it('shows nothing for a case that is not about this guest', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    expect(toGuestView(c, 'rsv-03585cf0370c', { data: world.service.data })).toBeNull();
  });

  it('proactive cases stay invisible until Guest Communication told the guest', async () => {
    const world = await makeWorld();
    const data = await packData();
    const [proposal] = detectLowLockBatteries(data, world.clock.now(), defaultConfig);
    const lock = must(
      await world.service.openProactive(proposal as NonNullable<typeof proposal>),
    ).case;
    expect(toGuestView(lock, 'rsv-198d6c3f0eda', { data })).toBeNull();
    const told = await run(world, {
      type: 'RecordGuestNotified',
      caseId: lock.id,
      actor: bot,
      reservationId: 'rsv-198d6c3f0eda',
      kind: 'warning',
      channel: 'chat',
    });
    const view = toGuestView(told.case, 'rsv-198d6c3f0eda', { data });
    expect(view?.headline).toContain('door access');
    expect(JSON.stringify(view)).not.toMatch(/battery|2580|1937|Sophie/i);
  });
});
