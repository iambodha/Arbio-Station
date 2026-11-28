import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import type { Case } from '../src/domain/case.js';
import { assessBuildingScope, findIncidentCandidates } from '../src/incidents/candidates.js';
import { bot, guestCase, lena, makeWorld, must, mustFail } from './fixtures.js';

const SARAH = {
  reservationId: 'rsv-03585cf0370c',
  conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
};
const DANIEL = {
  reservationId: 'rsv-198d6c3f0eda',
  conversationId: 'd587d360-6b38-477e-abde-294f2156ba58',
};
const ANNA = { reservationId: 'rsv-3eeb36b503f1' };

const open = async (
  world: Awaited<ReturnType<typeof makeWorld>>,
  o: Parameters<typeof guestCase>[0],
) => must(await world.service.openFromGuestCase(guestCase(o), bot)).case;

describe('building scope and merging (shared building + shared system + same category + window)', () => {
  it('front building heating is shared (HV Brandl); back building boilers are not', async () => {
    const world = await makeWorld();
    const sarah = await open(world, SARAH);
    const anna = await open(world, ANNA);
    expect(assessBuildingScope(sarah, world.service.data, defaultConfig)?.buildingId).toBe(
      'bld-c4dd6b9eba2c',
    );
    expect(assessBuildingScope(anna, world.service.data, defaultConfig)).toBeNull();
  });

  it('a different category in the same building is not a shared-system incident', async () => {
    const world = await makeWorld();
    const wifi = await open(world, { ...SARAH, category: 'internet', vulnerableGuests: false });
    expect(assessBuildingScope(wifi, world.service.data, defaultConfig)).toBeNull();
  });

  it('two heating reports in the front building within the window are one candidate; S01 is not part of it', async () => {
    const world = await makeWorld();
    const sarah = await open(world, SARAH);
    world.clock.advanceMinutes(30);
    const daniel = await open(world, { ...DANIEL, reportedAt: '2026-11-28T10:30:00+01:00' });
    const anna = await open(world, ANNA);
    const candidates = findIncidentCandidates(
      await world.service.list(),
      world.service.data,
      defaultConfig,
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.caseIds).toEqual([sarah.id, daniel.id]);
    expect(candidates[0]?.caseIds).not.toContain(anna.id);
  });

  it('reports far apart in time are not merged', async () => {
    const world = await makeWorld();
    await open(world, SARAH);
    world.clock.advanceMinutes(13 * 60);
    await open(world, DANIEL);
    expect(
      findIncidentCandidates(await world.service.list(), world.service.data, defaultConfig),
    ).toEqual([]);
  });

  it('a new report joins an open incident; children stay linked so each guest can be updated', async () => {
    const world = await makeWorld();
    const sarah = await open(world, SARAH);
    const first = must(await world.service.escalateToBuildingIncident(sarah.id, lena));
    const incident = first.incident;
    // Daniel arrives tonight in the same building: he gets a proactive live child case.
    expect(first.proactiveChildIds).toHaveLength(1);
    const daniel = await open(world, DANIEL);
    const joined = must(await world.service.escalateToBuildingIncident(daniel.id, lena));
    expect(joined.incident.id).toBe(incident.id);
    // His own report replaces the proactive child (a true duplicate, merged).
    const proactive = (await world.service.get(first.proactiveChildIds[0] ?? '')) as Case;
    expect(proactive.status).toBe('merged');
    expect(joined.incident.childCases.filter((ch) => ch.open).map((ch) => ch.id)).toEqual([
      sarah.id,
      daniel.id,
    ]);
    expect(joined.child.status).not.toBe('merged');
    expect(joined.child.parentId).toBe(incident.id);
    expect(
      joined.incident.affectedReservations.find((r) => r.reservationId === DANIEL.reservationId)
        ?.relation,
    ).toBe('arriving');
  });

  it('the incident refuses a child from another building', async () => {
    const world = await makeWorld();
    const sarah = await open(world, SARAH);
    const { incident } = must(await world.service.escalateToBuildingIncident(sarah.id, lena));
    const anna = await open(world, ANNA);
    const error = mustFail(await world.service.mergeIntoIncident(anna.id, incident.id, lena));
    expect(error.code).toBe('MERGE_NOT_ALLOWED');
    expect(((await world.service.get(anna.id)) as Case).status).toBe('open');
  });
});
