import { beforeAll, describe, expect, it } from 'vitest';
import type { Case } from '../../src/domain/case.js';
import type { CaseEvent } from '../../src/domain/events.js';
import type { GuestView } from '../../src/guest-view/project.js';
import { findIncidentCandidates } from '../../src/incidents/candidates.js';
import { type ReplayReport, replaySituations } from '../../src/simulation/harness.js';
import { makeWorld, type TestWorld } from '../fixtures.js';
import {
  ANNA,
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
  'Weiß',
  'Lindenhof Grundbesitz',
  'EUR',
  '€',
  'property_management',
  'guest_comm',
  'internal',
  'cas-',
  'HV ',
];

const assertNoLeak = (view: GuestView | null | undefined, otherGuest: readonly string[]) => {
  const text = JSON.stringify(view);
  for (const s of [...NEVER_SHOWN, ...otherGuest]) expect(text).not.toContain(s);
};

describe('Scenario S04 + S02: building incident, proactive lock task, S01 not merged', () => {
  let world: TestWorld;
  let state: S04S02State;
  let report: ReplayReport;
  let incident: Case;
  let incidentEvents: readonly CaseEvent[];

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
      enable: ENABLED_S04_S02,
      tick: () => world.service.tickAll(),
      until: new Date('2026-11-29T01:00:00+01:00'),
    });
    incident = (await world.service.get(state.incidentId)) as Case;
    incidentEvents = await world.service.history(state.incidentId);
  });

  it('maps every event (no unmapped, conditionals only when enabled)', () => {
    expect(report.unmapped.map((e) => e.key)).toEqual([]);
    expect(report.skippedConditional).toEqual([]);
    expect(report.handled).toHaveLength(15);
  });

  it("Sarah's cold shower becomes a building-scope incident handled by property_management_de, waiting on the building management", async () => {
    expect(incident.scope).toBe('building');
    expect(incident.refs.buildingId).toBe('bld-c4dd6b9eba2c');
    expect(incident.owningTeam).toBe('property_management_de');
    expect(incident.guestOwnerTeam).toBe('guest_comm_de_at');
    expect(incident.status).toBe('waiting_on_external');
    expect(incident.waitingOn).toBe('external_party');
    expect(incident.waitingReason).toBe('building_management');
    expect(incident.childCaseIds).toEqual([state.sarahCaseId]);
    const sarahCase = (await world.service.get(state.sarahCaseId)) as Case;
    expect(sarahCase.status).toBe('merged');
    expect(sarahCase.parentId).toBe(state.incidentId);
    expect(
      incident.subtickets.find((t) => t.kind === 'contact_building_management')?.owningTeam,
    ).toBe('property_management_de');
  });

  it("Daniel's reservation in Studio 11 is linked proactively and his guest view warns him", () => {
    const daniel = incident.affectedReservations.find((r) => r.reservationId === DANIEL);
    expect(daniel?.unitId).toBe('unt-04d1cfc2733a');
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

  it('updates in-stay guests on a 30-minute rhythm (HOW_WE_WORK §11)', () => {
    const due = incidentEvents.filter((e) => e.type === 'GuestUpdateDue');
    expect(due.length).toBeGreaterThan(3);
    expect(
      due.every((e) => e.type === 'GuestUpdateDue' && e.payload.reservationId !== undefined),
    ).toBe(true);
    const dueTimes = due.map((e) =>
      e.type === 'GuestUpdateDue' ? `${e.payload.reservationId} ${e.payload.dueAt}` : '',
    );
    // 30 min after the 10:00 first message, then 30 min after the 10:40 update, then every 30 min
    expect(dueTimes.slice(0, 3)).toEqual([
      `${SARAH} 2026-11-28T09:30:00.000Z`,
      `${SARAH} 2026-11-28T10:10:00.000Z`,
      `${SARAH} 2026-11-28T10:40:00.000Z`,
    ]);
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
    expect(lock.actions.find((a) => a.type === 'send_backup_key_code')?.state).toBe('executed');
  });

  it('S01 (Loft 31, back building, own boiler) is NOT merged although same property and also no heating', async () => {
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
    expect(incident.refs.reservationIds).toEqual(expect.arrayContaining([SARAH, DANIEL]));
  });
});
