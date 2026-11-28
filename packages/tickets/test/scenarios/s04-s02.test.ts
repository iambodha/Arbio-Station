import { beforeAll, describe, expect, it } from 'vitest';
import type { Case } from '../../src/domain/case.js';
import type { CaseEvent } from '../../src/domain/events.js';
import type { GuestView } from '../../src/guest-view/project.js';
import { findIncidentCandidates } from '../../src/incidents/candidates.js';
import { type ReplayReport, replaySituations } from '../../src/simulation/harness.js';
import { makeWorld, type TestWorld } from '../fixtures.js';
import {
  ANNA,
  checkpointsS04S02,
  DANIEL,
  ENABLED_S04_S02,
  handlersS04S02,
  type S04S02State,
  SARAH,
  setupS04S02,
  viewsOf,
} from './s04-s02.mapping.js';

/** Strings no guest may ever see in a view about this incident. */
const NEVER_SHOWN = [
  'Brandl',
  'Sophie',
  'Lena',
  'Marek',
  'Jonas',
  'Tomás',
  'Weiß',
  'Lindenhof Grundbesitz',
  'EUR',
  '€',
  'property_management',
  'guest_comm',
  'internal',
  'cas-',
  'HV ',
  'hnd-',
];

const assertNoLeak = (view: GuestView | null | undefined, otherGuest: readonly string[]) => {
  const text = JSON.stringify(view);
  for (const s of [...NEVER_SHOWN, ...otherGuest]) expect(text).not.toContain(s);
};

const ofType = <T extends CaseEvent['type']>(events: readonly CaseEvent[], type: T) =>
  events.filter((e): e is Extract<CaseEvent, { type: T }> => e.type === type);

describe('Scenario S04 + S02: building incident with live child cases, proactive lock task, S01 not attached', () => {
  let world: TestWorld;
  let state: S04S02State;
  let report: ReplayReport;
  let incident: Case;
  let sarahCase: Case;
  let danielChild: Case;
  let incidentEvents: readonly CaseEvent[];
  let sarahEvents: readonly CaseEvent[];

  beforeAll(async () => {
    world = await makeWorld();
    state = await setupS04S02(world);
    state.views = {
      ...state.views,
      ...Object.fromEntries(
        Object.entries(await viewsOf(world, state)).map(([k, v]) => [`${k}@10:00`, v]),
      ),
    };
    report = await replaySituations({
      data: world.service.data,
      situationIds: ['S04', 'S02'],
      clock: world.clock,
      handlers: handlersS04S02(world, state),
      checkpoints: checkpointsS04S02(world, state),
      enable: ENABLED_S04_S02,
      tick: () => world.service.tickAll(),
      until: new Date('2026-11-29T01:00:00+01:00'),
    });
    incident = (await world.service.get(state.incidentId)) as Case;
    sarahCase = (await world.service.get(state.sarahCaseId)) as Case;
    danielChild = (await world.service.get(state.danielChildId)) as Case;
    incidentEvents = await world.service.history(state.incidentId);
    sarahEvents = await world.service.history(state.sarahCaseId);
  });

  it('maps every event (no unmapped, conditionals only when enabled)', () => {
    expect(report.unmapped.map((e) => e.key)).toEqual([]);
    expect(report.skippedConditional).toEqual([]);
    expect(report.handled).toHaveLength(15);
  });

  it("Sarah's cold shower becomes a building-scope incident handled by property_management_de, waiting on the building management", () => {
    expect(incident.ticketKind).toBe('incident');
    expect(incident.scope).toBe('building');
    expect(incident.refs.buildingId).toBe('bld-c4dd6b9eba2c');
    expect(incident.owningTeam).toBe('property_management_de');
    expect(incident.assignee).toBe('sophie.wendt');
    expect(incident.guestOwnerTeam).toBe('guest_comm_de_at');
    expect(incident.status).toBe('waiting_on_external');
    expect(incident.waitingOn).toBe('external_party');
    expect(incident.waitingReason).toBe('building_management');
    // Whose move: the building management, chased by Guest Communication (who now makes the calls).
    expect(incident.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'HV Brandl',
      team: 'guest_comm_de_at',
      ticketId: incident.id,
    });
  });

  it("Sarah's case is a LIVE child (not merged): own owner, own nextActor, the incident's wait", () => {
    expect(incident.childCaseIds).toEqual([state.sarahCaseId, state.danielChildId]);
    expect(incident.childCases.map((ch) => [ch.id, ch.open])).toEqual([
      [state.sarahCaseId, true],
      [state.danielChildId, true],
    ]);
    expect(sarahCase.status).toBe('waiting_on_external');
    expect(sarahCase.parentId).toBe(state.incidentId);
    expect(sarahCase.owningTeam).toBe('guest_comm_de_at');
    expect(sarahCase.parent).toMatchObject({
      id: state.incidentId,
      waitingReason: 'building_management',
      expectedResolutionAt: '2026-11-30T07:00:00.000Z',
      expectedResolutionPrecision: 'day',
    });
    expect(sarahCase.nextActor).toMatchObject({
      kind: 'external_party',
      id: 'HV Brandl',
      ticketId: state.incidentId,
    });
    // The incident cannot close while its children are open.
    expect(incident.blockingChild?.open).toBe(true);
  });

  it('Property Management hands the building-management calls to Guest Communication (§11.4); accepted', () => {
    const task = incident.subtickets.find((t) => t.id === state.contactBmTaskId);
    expect(task?.owningTeam).toBe('guest_comm_de_at');
    expect(task?.handovers[0]).toMatchObject({
      from: 'property_management_de',
      to: 'guest_comm_de_at',
    });
    const requested = ofType(incidentEvents, 'HandoverRequested')[0];
    expect(requested?.payload.handover).toMatchObject({
      fromTeam: 'property_management_de',
      toTeam: 'guest_comm_de_at',
      requestedBy: { source: 'staff', actorId: 'sophie.wendt' },
    });
    expect(ofType(incidentEvents, 'HandoverAccepted')[0]?.payload).toMatchObject({
      owningTeam: 'guest_comm_de_at',
      assignee: 'lena.hartmann',
    });
  });

  it('shift ends hand Sarah’s case over: Lena → Tomás (accepted), Tomás → night phone (escalated, Marek accepts)', () => {
    const prompts = ofType(sarahEvents, 'ShiftEndPrompted').map((e) => [
      e.payload.assignee,
      e.payload.offDutyAt,
      e.occurredAt,
    ]);
    expect(prompts).toEqual([
      ['lena.hartmann', '2026-11-28T14:00:00.000Z', '2026-11-28T13:30:00.000Z'],
      ['tomas.ribeiro', '2026-11-28T22:00:00.000Z', '2026-11-28T21:30:00.000Z'],
    ]);
    expect(state.snapshots['sarah@14:35']?.nextActor).toMatchObject({
      kind: 'person',
      id: 'lena.hartmann',
      dueAt: '2026-11-28T14:00:00.000Z',
    });
    expect(state.snapshots['sarah@14:35']?.nextActor.reason).toContain('hand this over');
    expect(state.snapshots['sarah@14:50']?.nextActor).toMatchObject({
      kind: 'person',
      id: 'tomas.ribeiro',
    });
    expect(state.snapshots['sarah@14:50']?.nextActor.reason).toContain('Accept or decline');
    const escalated = ofType(sarahEvents, 'HandoverEscalated');
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.payload).toMatchObject({
      waitedMinutes: 15,
      escalatedTo: { kind: 'team', id: 'guest_comm_de_at' },
    });
    expect(state.snapshots['sarah@23:05']?.nextActor).toMatchObject({
      kind: 'team',
      id: 'guest_comm_de_at',
    });
    expect(ofType(sarahEvents, 'HandoverAccepted').map((e) => e.payload.assignee)).toEqual([
      'tomas.ribeiro',
      'marek.nowak',
    ]);
    expect(sarahCase.assignee).toBe('marek.nowak');
    // Guest Communication stays the guest owner throughout.
    expect(sarahCase.guestOwnerTeam).toBe('guest_comm_de_at');
  });

  it("Daniel's reservation in Studio 11 gets a proactive live child case and his guest view warns him", () => {
    expect(danielChild.origin.detector).toBe('building_incident_child');
    expect(danielChild.parentId).toBe(state.incidentId);
    expect(danielChild.owningTeam).toBe('guest_comm_de_at');
    expect(danielChild.affectedReservations).toEqual([
      expect.objectContaining({
        reservationId: DANIEL,
        unitId: 'unt-04d1cfc2733a',
        relation: 'arriving',
      }),
    ]);
    expect(danielChild.subtickets[0]).toMatchObject({ kind: 'contact_guest', status: 'done' });
    expect(danielChild.status).toBe('waiting_on_external');
    const morning = state.views['daniel@10:00'];
    expect(morning?.headline).toBe(
      'Before you arrive: the heating and hot water in the building is being repaired by the building management.',
    );
    expect(morning?.nextStep).toContain('Saturday 28 November at 16:00');
    const afternoon = state.views['daniel@16:10'];
    expect(afternoon?.nextStep).toContain('Monday 30 November');
    expect(afternoon?.timeWindow?.text).toBe('Monday 30 November');
    assertNoLeak(morning, ['Sarah', 'Whitfield', 'Balcony', SARAH]);
    assertNoLeak(afternoon, ['Sarah', 'Whitfield', 'Balcony', SARAH]);
  });

  it('Sarah sees the incident, only what applies to her', () => {
    const sarah = state.views['sarah@16:10'];
    expect(sarah?.headline).toBe(
      'The building management is repairing the heating and hot water for the whole building.',
    );
    expect(sarah?.nextStep).toBe('Expected to work again: Monday 30 November.');
    assertNoLeak(sarah, ['Daniel', 'Okafor', 'Studio', DANIEL]);
  });

  it('updates in-stay guests on a 30-minute rhythm, on their own child case (HOW_WE_WORK §11)', () => {
    const due = ofType(sarahEvents, 'GuestUpdateDue');
    expect(due.length).toBeGreaterThan(3);
    const dueTimes = due.map((e) => `${e.payload.reservationId} ${e.payload.dueAt}`);
    // 30 min after the 10:00 first message, then 30 min after the 10:40 update, then every 30 min
    expect(dueTimes.slice(0, 3)).toEqual([
      `${SARAH} 2026-11-28T09:30:00.000Z`,
      `${SARAH} 2026-11-28T10:10:00.000Z`,
      `${SARAH} 2026-11-28T10:40:00.000Z`,
    ]);
    // The incident no longer reminds about guests it delegated to its children.
    expect(ofType(incidentEvents, 'GuestUpdateDue')).toEqual([]);
  });

  it('the low lock battery on Studio 11 created its own proactive task before his arrival, and chased it', async () => {
    const lock = (await world.service.get(state.lockCaseId)) as Case;
    expect(lock.origin.detector).toBe('lock_battery_low');
    expect(lock.createdAt).toBe('2026-11-28T09:00:00.000Z');
    expect(lock.parentId).toBeNull();
    const task = lock.subtickets.find((t) => t.kind === 'replace_lock_battery');
    expect(task?.owningTeam).toBe('property_management_de');
    expect(task?.dueAt).toBe('2026-11-28T14:00:00.000Z'); // 15:00 check-in
    const history = await world.service.history(state.lockCaseId);
    expect(
      history.some((e) => e.type === 'SlaBreached' && e.payload.subticketId === task?.id),
    ).toBe(true);
    expect(lock.priority).toBe('urgent');
    const notes = lock.internalNotes.map((n) => n.text).join(' ');
    expect(notes).toContain('kne-c0ef2ad3446e');
    expect(notes).toContain('operationalInfo.notes');
    // Access codes never reach events (SECURITY.md): not in notes, warnings or any payload.
    expect(JSON.stringify(history)).not.toMatch(/2580|1937|833445/);
  });

  it('S02 23:47: the bot sends an intent; Marek approves the backup code; it is NOT released because Studio 11’s sources disagree', async () => {
    const lock = (await world.service.get(state.lockCaseId)) as Case;
    const history = await world.service.history(state.lockCaseId);
    // The bot sent an intent, the planner proposed the release with the conflict as a reason.
    const proposal = lock.proposals.find((p) => p.trigger.ref === 'S02-daniel-2347');
    expect(
      proposal?.steps.map((st) => (st.kind === 'propose_action' ? st.actionType : st.kind)),
    ).toEqual(['release_backup_code']);
    expect(proposal?.reasons.map((r) => r.code)).toContain('conflicting_backup_codes');
    // Marek's one tap approved it (he may: one tap for Guest Communication) …
    const release = lock.actions.find((a) => a.type === 'release_backup_code');
    expect(release?.state).toBe('approved');
    expect(release?.approvals.map((a) => a.actorId)).toEqual(['marek.nowak']);
    // … but the verified guest's request was refused: the key box code is not certain.
    expect(state.releaseRules).toEqual(['false:backup_code_sources_disagree']);
    expect(ofType(history, 'AccessCodeReleased')).toEqual([]);
    expect(ofType(history, 'ActionExecuted').map((e) => e.payload.actionId)).not.toContain(
      release?.id,
    );
    // The lockout stays urgent and with Property Management (on call) to solve on site.
    expect(lock.priority).toBe('urgent');
    expect(lock.owningTeam).toBe('property_management_de');
    expect(JSON.stringify(history)).not.toMatch(/2580|1937|833445/);
  });

  it('S01 (Loft 31, back building, own boiler) is NOT attached although same property and also no heating', async () => {
    expect(state.escalateAnnaError).toBe('MERGE_NOT_ALLOWED');
    const anna = (await world.service.get(state.annaCaseId)) as Case;
    expect(anna.parentId).toBeNull();
    expect(anna.status).not.toBe('merged');
    const candidates = findIncidentCandidates(
      await world.service.list(),
      world.service.data,
      world.service.config,
    );
    expect(candidates.flatMap((c) => c.caseIds)).not.toContain(state.annaCaseId);
    expect(incident.refs.reservationIds).not.toContain(ANNA);
    expect(incident.childCaseIds).not.toContain(state.annaCaseId);
    expect(incident.refs.reservationIds).toEqual(expect.arrayContaining([SARAH, DANIEL]));
  });
});
