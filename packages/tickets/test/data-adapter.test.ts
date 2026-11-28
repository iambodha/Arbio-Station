import { describe, expect, it } from 'vitest';
import { loadArbioPack } from '../src/data/load.js';
import { at, DATA_DIR, packData, SNAPSHOT } from './helpers.js';

describe('data adapter', () => {
  it('validates every file of the pack and matches the counts in _meta.json', async () => {
    const pack = await loadArbioPack(DATA_DIR);
    expect(pack.units).toHaveLength(10);
    expect(pack.propertyLayers).toHaveLength(11);
    expect(pack.reservations).toHaveLength(95);
    expect(pack.people).toHaveLength(33);
    expect(pack.jobs).toHaveLength(99);
    expect(pack.smartLocks.devices).toHaveLength(11);
    expect(pack.smartLocks.accessCodes).toHaveLength(70);
    expect(pack.situations).toHaveLength(14);
    expect(new Date(pack.meta.snapshotAt).getTime()).toBe(SNAPSHOT.getTime());
  });

  it('resolves unit → building → property → city with inheritance (unit wins)', async () => {
    const data = await packData();
    const loft = data.resolveUnit('unt-a80ad179fd0b');
    expect(loft?.name).toBe('Lindenhof Loft 31');
    expect(loft?.building.resourceId).toBe('bld-650cdd7b0c00');
    expect(loft?.property.resourceId).toBe('prp-0efd576848a5');
    expect(loft?.cityName).toBe('Berlin');
    expect(loft?.timeZone).toBe('Europe/Berlin');
    expect(loft?.region.propertyManagementTeam).toBe('property_management_de');
    // check-out time is only stored on the property layer
    expect(loft?.checkOutTime).toBe('11:00');
    // gate (property) → back building door (building) → apartment door (unit)
    expect(loft?.checkInSteps.map((s) => s.accessPoint)).toEqual([
      'main_gate',
      'building_door',
      'apartment_door',
      'apartment_door',
    ]);
    expect(loft?.propertyOwner?.lastName).toBe('Lindenhof Grundbesitz GmbH');
    expect(loft?.buildingManagement?.lastName).toBe('Brandl');

    const vienna = data.resolveUnit('unt-7c8c5824772c');
    expect(vienna?.timeZone).toBe('Europe/Vienna');
    expect(vienna?.region.propertyManagementTeam).toBe('property_management_at');
    expect(vienna?.checkOutTime).toBe('10:00');

    // The Stadtbahn studio stores its own owner contact on the unit: unit wins.
    expect(data.resolveUnit('unt-cab3955b7c25')?.propertyOwner?.lastName).toBe('Lechner');
  });

  it('knows which units share a building', async () => {
    const data = await packData();
    expect(data.shareBuilding('unt-6afae923ccc8', 'unt-04d1cfc2733a')).toBe(true); // 21 + 11, front
    expect(data.shareBuilding('unt-6afae923ccc8', 'unt-a80ad179fd0b')).toBe(false); // 21 vs Loft 31
    expect(
      data
        .unitsInBuilding('bld-c4dd6b9eba2c')
        .map((u) => u.profile.name)
        .sort(),
    ).toEqual(['Lindenhof Balcony 21', 'Lindenhof Studio 11']);
  });

  it('finds active and upcoming stays in a building for a time window', async () => {
    const data = await packData();
    const stays = data.activeAndUpcoming(
      { buildingId: 'bld-c4dd6b9eba2c' },
      SNAPSHOT,
      at('2026-11-29T10:00:00'),
    );
    expect(stays.map((s) => [s.reservation.guest.fullName, s.relation])).toEqual([
      ['Sarah Whitfield', 'in_stay'],
      ['Daniel Okafor', 'arriving'],
    ]);
  });

  it('indexes jobs, locks, access codes, knowledge and conversations', async () => {
    const data = await packData();
    expect(data.jobsForReservation('rsv-20f03ee86992').map((j) => j.jobId)).toEqual([31961140]);
    expect(data.unitIdsForLock('sml-a8eb8ee4c426')).toEqual(['unt-04d1cfc2733a']);
    expect(data.accessCodesForReservation('rsv-198d6c3f0eda')).toHaveLength(3);
    const titles = data.knowledgeForUnit('unt-04d1cfc2733a').map((k) => k.latestRevision.title);
    expect(titles).toContain('Studio 11: door and keypad'); // unit link
    expect(titles).toContain('Lindenhof house manual'); // property link
    expect(titles).toContain('Berlin: Sundays and public holidays'); // city link
    expect(data.conversationsForReservation('rsv-3eeb36b503f1')).toHaveLength(1);
  });

  it('encodes team availability from people.json as config', async () => {
    const data = await packData();
    const saturday10 = SNAPSHOT;
    expect(data.isTeamAvailable('guest_comm_de_at', saturday10)).toBe(true);
    expect(data.isTeamAvailable('guest_experience', saturday10)).toBe(false);
    expect(data.teamAvailability('property_management_de', saturday10)).toBe('on_call');
    expect(data.isTeamAvailable('central_ops', saturday10)).toBe(true);
    expect(data.teamAvailability('guest_comm_de_at', at('2026-11-28T23:30:00'))).toBe('on_call');
    expect(data.isTeamAvailable('guest_experience', at('2026-11-30T09:00:00'))).toBe(true);
    expect(data.isTeamAvailable('finops', at('2026-11-30T17:00:00'))).toBe(false);
  });
});
