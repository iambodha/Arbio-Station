import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import { childCaseRef, parentSummaryOf } from '../src/core/tree.js';
import { detectLowLockBatteries } from '../src/detectors/lock-battery.js';
import type { Case } from '../src/domain/case.js';
import type { CaseEvent } from '../src/domain/events.js';
import { closeBlockers } from '../src/domain/status.js';
import { toGuestView } from '../src/guest-view/project.js';
import { assessBuildingScope, proposeBuildingIncident } from '../src/incidents/candidates.js';
import {
  bot,
  guestCase,
  lastPolicy,
  lena,
  makeWorld,
  must,
  mustFail,
  openAnna,
  run,
  sophie,
  system,
  type TestWorld,
} from './fixtures.js';

const SARAH = 'rsv-03585cf0370c';
const DANIEL = 'rsv-198d6c3f0eda';
const HV_BRANDL = { kind: 'building_management', name: 'HV Brandl' } as const;

const ofType = <T extends CaseEvent['type']>(events: readonly CaseEvent[], type: T) =>
  events.filter((e): e is Extract<CaseEvent, { type: T }> => e.type === type);

interface Tree {
  readonly world: TestWorld;
  readonly incidentId: string;
  readonly sarahId: string;
  readonly danielId: string;
}

const get = async (t: Tree, id: string) => (await t.world.service.get(id)) as Case;

const tree = async (): Promise<Tree> => {
  const world = await makeWorld();
  const sarah = must(
    await world.service.openFromGuestCase(
      guestCase({
        reservationId: SARAH,
        conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
        vulnerableGuests: false,
      }),
      bot,
    ),
  ).case;
  const link = must(await world.service.escalateToBuildingIncident(sarah.id, lena));
  return {
    world,
    incidentId: link.incident.id,
    sarahId: sarah.id,
    danielId: link.proactiveChildIds[0] ?? '',
  };
};

const tell = (t: Tree, caseId: string, reservationId: string, kind: 'warning' | 'resolution') =>
  run(t.world, {
    type: 'RecordGuestNotified',
    caseId,
    actor: bot,
    reservationId,
    kind,
    channel: 'chat',
  });

describe('live child cases under a building incident', () => {
  it('the reporter’s case is attached live; every other affected guest gets a proactive child case', async () => {
    const t = await tree();
    const incident = await get(t, t.incidentId);
    const sarah = await get(t, t.sarahId);
    const daniel = await get(t, t.danielId);
    expect(incident.childCaseIds).toEqual([t.sarahId, t.danielId]);
    expect(sarah).toMatchObject({ status: 'open', parentId: t.incidentId });
    expect(daniel).toMatchObject({
      ticketKind: 'case',
      owningTeam: 'guest_comm_de_at',
      guestOwnerTeam: 'guest_comm_de_at',
      guestVisibility: 'always',
      parentId: t.incidentId,
      category: 'heating_hot_water',
    });
    expect(daniel.affectedReservations.map((r) => [r.reservationId, r.relation])).toEqual([
      [DANIEL, 'arriving'],
    ]);
    expect(daniel.subtickets[0]).toMatchObject({
      kind: 'contact_guest',
      owningTeam: 'guest_comm_de_at',
      dueAt: '2026-11-28T14:00:00.000Z',
    });
    // Both copies are current: the incident's ChildRefs and each child's ParentSummary.
    expect(incident.childCases).toEqual([childCaseRef(sarah), childCaseRef(daniel)]);
    expect(sarah.parent).toEqual(parentSummaryOf(incident));
    expect(daniel.parent).toEqual(parentSummaryOf(incident));
    // The incident holds the building work; guest work lives on the children.
    expect(incident.subtickets.map((s) => s.kind)).toEqual(['contact_building_management']);
  });

  it('escalating again (or a child) changes nothing: no second incident, no duplicate children', async () => {
    const t = await tree();
    const again = must(await t.world.service.escalateToBuildingIncident(t.sarahId, lena));
    expect(again.incident.id).toBe(t.incidentId);
    expect(again.proactiveChildIds).toEqual([]);
    expect((await get(t, t.incidentId)).childCaseIds).toEqual([t.sarahId, t.danielId]);
    expect(await t.world.service.list()).toHaveLength(3);
  });

  it('child → parent: a change on the child updates the incident’s ChildRef (and its nextActor)', async () => {
    const t = await tree();
    await run(t.world, {
      type: 'ClaimTicket',
      caseId: t.sarahId,
      actor: lena,
      ticketId: t.sarahId,
    });
    const incident = await get(t, t.incidentId);
    expect(incident.childCases.find((ch) => ch.id === t.sarahId)).toMatchObject({
      assignee: 'lena.hartmann',
      nextActor: { kind: 'person', id: 'lena.hartmann' },
    });
    // Sarah's case is due first: the incident's move is hers (Lena).
    expect(incident.blockingChild?.id).toBe(t.sarahId);
    expect(incident.nextActor).toMatchObject({ kind: 'person', id: 'lena.hartmann' });
  });

  it('parent → children: the incident’s wait and ETA reach every child; children wait with it', async () => {
    const t = await tree();
    await run(t.world, {
      type: 'RecordExternalReport',
      caseId: t.incidentId,
      actor: sophie,
      party: HV_BRANDL,
      outcome: { kind: 'plan', eta: '2026-11-28T15:00:00.000Z', etaPrecision: 'time' },
      text: 'Pump replaced by 16:00',
    });
    for (const id of [t.sarahId, t.danielId]) {
      const child = await get(t, id);
      expect(child.status).toBe('waiting_on_external');
      expect(child.parent).toMatchObject({
        status: 'waiting_on_external',
        waitingReason: 'building_management',
        expectedResolutionAt: '2026-11-28T15:00:00.000Z',
      });
      expect(child.nextActor).toMatchObject({
        kind: 'external_party',
        id: 'HV Brandl',
        ticketId: t.incidentId,
      });
    }
    // The building management cannot fix it: the incident and its children work again.
    await run(t.world, {
      type: 'RecordExternalReport',
      caseId: t.incidentId,
      actor: sophie,
      party: HV_BRANDL,
      outcome: { kind: 'no_fix_possible' },
      text: 'Pump not available',
    });
    expect((await get(t, t.incidentId)).status).toBe('in_progress');
    expect((await get(t, t.sarahId)).status).toBe('in_progress');
  });

  it('a child copies the incident’s external party only while the incident itself waits on it', async () => {
    const t = await tree();
    await run(t.world, {
      type: 'ChangeStatus',
      caseId: t.incidentId,
      actor: sophie,
      to: 'in_progress',
      reason: 'On it',
    });
    await run(t.world, {
      type: 'SetExpectedResolution',
      caseId: t.sarahId,
      actor: lena,
      at: '2026-11-28T11:00:00.000Z',
      precision: 'time',
      waitingReason: 'technician_visit',
      reason: 'Own electric heater delivery',
    });
    await run(t.world, {
      type: 'ChangeStatus',
      caseId: t.sarahId,
      actor: lena,
      to: 'waiting_on_external',
      reason: 'Heater delivery',
    });
    const sarah = await get(t, t.sarahId);
    expect(sarah.status).toBe('waiting_on_external');
    expect(sarah.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'technician',
      ticketId: t.sarahId,
      reason: 'Waiting for the technician',
    });
  });

  it('the incident’s fix confirms each child (by parent_incident); a child closes only when its guest is told; the incident closes last', async () => {
    const t = await tree();
    await tell(t, t.danielId, DANIEL, 'warning');
    await tell(t, t.sarahId, SARAH, 'warning');
    await run(t.world, { type: 'ConfirmFix', caseId: t.incidentId, actor: sophie, note: 'Runs' });
    for (const id of [t.sarahId, t.danielId]) {
      const child = await get(t, id);
      expect(child.status).toBe('resolved_pending_guest_notice');
      expect(child.fix.confirmedBy).toBe('parent_incident');
      expect(ofType(await t.world.service.history(id), 'FixConfirmed')[0]).toMatchObject({
        source: 'system',
        payload: { by: 'parent_incident' },
      });
    }
    const incident = await get(t, t.incidentId);
    expect(closeBlockers(incident)).toEqual(['open_subtickets', 'open_child_cases']);
    expect(
      mustFail(
        await t.world.service.execute({
          type: 'ChangeStatus',
          caseId: t.incidentId,
          actor: sophie,
          to: 'closed',
          reason: 'done?',
        }),
      ).code,
    ).toBe('CLOSE_GUARD_FAILED');
    // Sarah told → her case closes; the incident sees it.
    await tell(t, t.sarahId, SARAH, 'resolution');
    expect((await get(t, t.sarahId)).status).toBe('closed');
    expect((await get(t, t.incidentId)).childCases.find((c) => c.id === t.sarahId)?.open).toBe(
      false,
    );
    const contactBm = incident.subtickets[0]?.id ?? '';
    await run(t.world, {
      type: 'CompleteSubticket',
      caseId: t.incidentId,
      actor: sophie,
      subticketId: contactBm,
    });
    expect((await get(t, t.incidentId)).status).toBe('resolved_pending_guest_notice');
    // Daniel's warning task and his resolution notice: then the last child and the incident close.
    const daniel = await get(t, t.danielId);
    await run(t.world, {
      type: 'CompleteSubticket',
      caseId: t.danielId,
      actor: lena,
      subticketId: daniel.subtickets[0]?.id ?? '',
    });
    await tell(t, t.danielId, DANIEL, 'resolution');
    expect((await get(t, t.danielId)).status).toBe('closed');
    const closed = await get(t, t.incidentId);
    expect(closed.status).toBe('closed');
    expect(closed.nextActor).toMatchObject({ kind: 'team', reason: 'Closed' });
  });

  it('the incident reopened → children confirmed by it reopen too', async () => {
    const t = await tree();
    await run(t.world, { type: 'ConfirmFix', caseId: t.incidentId, actor: sophie });
    expect((await get(t, t.sarahId)).status).toBe('resolved_pending_guest_notice');
    await run(t.world, {
      type: 'Reopen',
      caseId: t.incidentId,
      actor: sophie,
      reason: 'Cold again',
    });
    const sarah = await get(t, t.sarahId);
    expect(sarah.status).toBe('in_progress');
    expect(sarah.fix.confirmedAt).toBeNull();
    expect(ofType(await t.world.service.history(t.sarahId), 'CaseReopened')).toHaveLength(1);
  });

  it('blockingChild covers child cases: the open child (subticket or case) with the earliest due time', async () => {
    const t = await tree();
    const incident = await get(t, t.incidentId);
    const sarah = await get(t, t.sarahId);
    // Sarah reported at 07:48 (high → due 09:48) and is due before anything else.
    expect(sarah.dueAt).toBe('2026-11-28T08:48:00.000Z');
    expect(incident.children.map((ch) => ch.id)).toEqual([
      incident.subtickets[0]?.id,
      t.sarahId,
      t.danielId,
    ]);
    expect(incident.blockingChild?.id).toBe(t.sarahId);
  });

  it('syncs are idempotent and cannot loop: a quiet tick or a no-op adds nothing', async () => {
    const t = await tree();
    const before = (await t.world.service.history(t.incidentId)).length;
    await run(t.world, {
      type: 'LinkConversation',
      caseId: t.sarahId,
      actor: bot,
      conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
    });
    expect((await t.world.service.history(t.incidentId)).length).toBe(before);
    const sarah = await get(t, t.sarahId);
    const same = await run(t.world, {
      type: 'SyncChildTicket',
      caseId: t.incidentId,
      actor: system,
      child: childCaseRef(sarah),
    });
    expect(same.events).toEqual([]);
    const incident = await get(t, t.incidentId);
    const back = await run(t.world, {
      type: 'SyncParentTicket',
      caseId: t.sarahId,
      actor: system,
      parent: parentSummaryOf(incident),
    });
    expect(back.events).toEqual([]);
    await t.world.service.tickAll();
    const once = await Promise.all(
      [t.incidentId, t.sarahId, t.danielId].map(
        async (id) => (await t.world.service.history(id)).length,
      ),
    );
    expect(await t.world.service.tickAll()).toEqual([]);
    const twice = await Promise.all(
      [t.incidentId, t.sarahId, t.danielId].map(
        async (id) => (await t.world.service.history(id)).length,
      ),
    );
    expect(twice).toEqual(once);
  });

  it('a proactive case for the same guest (lock battery) stays separate from the incident child', async () => {
    const t = await tree();
    const [lock] = detectLowLockBatteries(
      t.world.service.data,
      t.world.clock.now(),
      t.world.service.config,
    );
    if (!lock) throw new Error('expected the lock battery detector to fire for Studio 11');
    const opened = must(await t.world.service.openOrAttach(lock));
    expect(opened.case.id).not.toBe(t.danielId);
    expect(opened.case.parentId).toBeNull();
    expect((await get(t, t.danielId)).subtickets.map((s) => s.kind)).toEqual(['contact_guest']);
  });

  it('syncs are system-only and checked against the tree', async () => {
    const t = await tree();
    const sarah = await get(t, t.sarahId);
    const byBot = await run(t.world, {
      type: 'SyncChildTicket',
      caseId: t.incidentId,
      actor: bot,
      child: childCaseRef(sarah),
    });
    expect(lastPolicy(byBot.events)).toMatchObject({ allowed: false, rule: 'actor_not_allowed' });
    const anna = await openAnna(t.world);
    expect(
      mustFail(
        await t.world.service.execute({
          type: 'SyncChildTicket',
          caseId: t.incidentId,
          actor: system,
          child: childCaseRef(anna),
        }),
      ).code,
    ).toBe('UNKNOWN_TICKET');
    const incident = await get(t, t.incidentId);
    expect(
      mustFail(
        await t.world.service.execute({
          type: 'SyncParentTicket',
          caseId: anna.id,
          actor: system,
          parent: parentSummaryOf(incident),
        }),
      ).code,
    ).toBe('UNKNOWN_TICKET');
  });

  it('AttachToIncident: an incident is never a child; a child has one parent; attaching twice is a no-op', async () => {
    const t = await tree();
    expect(
      mustFail(
        await t.world.service.execute({
          type: 'AttachToIncident',
          caseId: t.incidentId,
          actor: lena,
          incidentId: t.sarahId,
        }),
      ).code,
    ).toBe('MERGE_NOT_ALLOWED');
    expect(
      mustFail(
        await t.world.service.execute({
          type: 'AttachToIncident',
          caseId: t.sarahId,
          actor: lena,
          incidentId: 'cas-0000000000ff',
        }),
      ).code,
    ).toBe('MERGE_NOT_ALLOWED');
    const again = await run(t.world, {
      type: 'AttachToIncident',
      caseId: t.sarahId,
      actor: lena,
      incidentId: t.incidentId,
    });
    expect(again.events).toEqual([]);
  });

  it('the 30-minute guest updates live on the children; an incident without children keeps them', async () => {
    const t = await tree();
    await tell(t, t.sarahId, SARAH, 'warning');
    t.world.clock.advanceMinutes(30);
    const events = await t.world.service.tickAll();
    expect(
      ofType(events, 'GuestUpdateDue').map((e) => [e.caseId, e.payload.reservationId]),
    ).toEqual([[t.sarahId, SARAH]]);
    // An incident opened directly (no live children) still reminds about its guests itself.
    const world = await makeWorld();
    const sarah = must(
      await world.service.openFromGuestCase(
        guestCase({ reservationId: SARAH, conversationId: 'c-1', vulnerableGuests: false }),
        bot,
      ),
    ).case;
    const assessment = assessBuildingScope(sarah, world.service.data, defaultConfig);
    if (!assessment) throw new Error('expected a building scope');
    const incident = must(
      await world.service.openProactive(
        proposeBuildingIncident(
          assessment,
          [sarah],
          world.service.data,
          world.clock.now(),
          defaultConfig,
        ),
      ),
    ).case;
    world.clock.advanceMinutes(5);
    const direct = ofType(await world.service.tickAll(), 'GuestUpdateDue');
    expect(direct.map((e) => e.caseId)).toContain(incident.id);
  });

  it('a child’s guest view shows the incident’s wait and ETA honestly, nothing else of it', async () => {
    const t = await tree();
    await run(t.world, {
      type: 'RecordExternalReport',
      caseId: t.incidentId,
      actor: sophie,
      party: HV_BRANDL,
      outcome: { kind: 'plan', eta: '2026-11-30T07:00:00.000Z', etaPrecision: 'day' },
      text: 'SECRET internal: HV Brandl says Monday, Petra Brandl +49 30 23125 061',
    });
    const data = t.world.service.data;
    const sarah = toGuestView(await get(t, t.sarahId), SARAH, { data });
    expect(sarah).toMatchObject({
      status: 'waiting_for_partner',
      headline:
        'The building management is repairing the heating and hot water for the whole building.',
      nextStep: 'Expected to work again: Monday 30 November.',
      timeWindow: { until: '2026-11-30T07:00:00.000Z', text: 'Monday 30 November' },
    });
    const daniel = toGuestView(await get(t, t.danielId), DANIEL, { data });
    expect(daniel?.headline).toContain('Before you arrive');
    for (const view of [sarah, daniel]) {
      const text = JSON.stringify(view);
      for (const s of ['SECRET', 'Brandl', '+49', 'cas-', 'property_management', 'internal']) {
        expect(text).not.toContain(s);
      }
    }
    expect(JSON.stringify(sarah)).not.toContain(DANIEL);
    expect(JSON.stringify(daniel)).not.toContain(SARAH);
    // Not your case: nothing.
    expect(toGuestView(await get(t, t.danielId), SARAH, { data })).toBeNull();
  });
});
