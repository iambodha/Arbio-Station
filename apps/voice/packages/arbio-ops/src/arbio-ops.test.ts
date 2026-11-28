import {
  buildingOccupancySchema,
  conflictWarningSchema,
  proactiveSignalSchema
} from '@arbio-station/voice-contracts';
import { describe, expect, it } from 'vitest';
import {
  ArbioOpsStore,
  createArbioOpsStore,
  createInMemoryArbioDataset,
  getBuildingOccupancy,
  loadArbioDataset,
  loadArbioDatasetAsync,
  resolveDefaultArbioDataDir,
  resolveSafeDataPath
} from './index.js';

const SNAPSHOT_SAT_10 = '2026-11-28T10:00:00+01:00';

const UNIT_IDS = {
  studio11: 'unt-04d1cfc2733a',
  balcony21: 'unt-6afae923ccc8',
  gardenFlat02: 'unt-f781c5368a2e',
  loft31: 'unt-a80ad179fd0b',
  kanalblickLoft: 'unt-01c572fed84c',
  kanalblick12: 'unt-467bd4d4d64f',
  hofgartenTop3: 'unt-a3bd2dc97b50',
  hofgartenTop7: 'unt-7c8c5824772c',
  hofgartenPenthouse: 'unt-f7264edf7620',
  stadtbahnStudio: 'unt-cab3955b7c25'
} as const;

describe('arbio-ops loader & path safety', () => {
  it('loads the complete fixtures/arbio_data dataset synchronously and asynchronously', async () => {
    const syncData = loadArbioDataset();
    const asyncData = await loadArbioDatasetAsync();

    expect(syncData.meta.snapshotAt).toBe(SNAPSHOT_SAT_10);
    expect(syncData.properties).toHaveLength(11);
    expect(syncData.units).toHaveLength(10);
    expect(syncData.reservations).toHaveLength(95);
    expect(syncData.knowledge).toHaveLength(18);
    expect(syncData.emails).toHaveLength(5);
    expect(syncData.smartLocks.devices).toHaveLength(11);
    expect(syncData.smartLocks.accessCodes).toHaveLength(70);
    expect(syncData.jobs).toHaveLength(99);
    expect(syncData.people).toHaveLength(33);
    expect(syncData.situations).toHaveLength(14);
    expect(syncData.conversations).toHaveLength(39);

    expect(asyncData.units).toHaveLength(syncData.units.length);
    expect(asyncData.meta.snapshotAt).toBe(syncData.meta.snapshotAt);
  });

  it('rejects path traversal and unsafe paths', () => {
    const baseDir = resolveDefaultArbioDataDir();
    expect(() => resolveSafeDataPath(baseDir, '../secrets.json')).toThrow(/traversal/i);
    expect(() => resolveSafeDataPath(baseDir, '/etc/passwd')).toThrow(/unsafe/i);
    expect(() => resolveSafeDataPath(baseDir, 'units.json\0.txt')).toThrow(/unsafe/i);
    expect(() => loadArbioDataset({ dataDir: '../outside' })).toThrow(/traversal/i);
  });

  it('supports constructing ArbioOpsStore from an in-memory dataset', () => {
    const base = loadArbioDataset();
    const cloned = createInMemoryArbioDataset({}, base);
    const store = createArbioOpsStore({ dataset: cloned });
    expect(store.listUnitsSummary()).toHaveLength(10);
  });
});

describe('arbio-ops 4-layer hierarchy & unit summaries', () => {
  const store = new ArbioOpsStore();

  it('resolves 4-layer hierarchy for Lindenhof Loft 31, Studio 11, Kanalblick 1.2, and Stadtbahn Studio', () => {
    const loft31 = store.resolveUnitHierarchy(UNIT_IDS.loft31);
    expect(loft31).not.toBeNull();
    expect(loft31!.city.city).toBe('Berlin');
    expect(loft31!.property.profile.name).toBe('Lindenhof');
    expect(loft31!.building.idReference).toBe('BLD-9012');
    expect(loft31!.buildingName).toContain('Hinterhaus');
    expect(loft31!.unit.profile.name).toBe('Lindenhof Loft 31');

    const studio11 = store.resolveUnitHierarchy(UNIT_IDS.studio11);
    expect(studio11).not.toBeNull();
    expect(studio11!.building.idReference).toBe('BLD-9011');
    expect(studio11!.buildingName).toContain('Vorderhaus');

    const kb12 = store.resolveUnitHierarchy(UNIT_IDS.kanalblick12);
    expect(kb12).not.toBeNull();
    expect(kb12!.city.city).toBe('Berlin');
    expect(kb12!.property.profile.name).toBe('Kanalblick');
    expect(kb12!.unit.profile.wifiDetails?.ssid).toBe('KB12-5G');

    const stadtbahn = store.resolveUnitHierarchy(UNIT_IDS.stadtbahnStudio);
    expect(stadtbahn).not.toBeNull();
    expect(stadtbahn!.city.city).toBe('Wien');
    expect(stadtbahn!.property.profile.name).toBe('Stadtbahnbogen');
  });

  it('extracts structured owner constraints (Frau Weiß >300 EUR & Herr Lechner pre-work consent)', () => {
    const loft31Staff = store.getUnitContext(UNIT_IDS.loft31, 'staff');
    expect(loft31Staff).not.toBeNull();
    expect(loft31Staff!.ownerConstraints).toHaveLength(1);
    expect(loft31Staff!.ownerConstraints[0]!.contactPerson).toBe('Frau Weiß');
    expect(loft31Staff!.ownerConstraints[0]!.repairApprovalThresholdEur).toBe(300);
    expect(loft31Staff!.ownerConstraints[0]!.requiresPreWorkConsent).toBe(false);
    // Kowalczyk 4,380 EUR boiler quote email matches Loft 31 (HH 3. OG) and NOT Studio 11
    expect(loft31Staff!.emails.some((e) => e.body.includes('4.380,00 EUR'))).toBe(true);

    const studio11Staff = store.getUnitContext(UNIT_IDS.studio11, 'staff');
    expect(studio11Staff!.emails.some((e) => e.body.includes('4.380,00 EUR'))).toBe(false);
    expect(studio11Staff!.smartLocks.some((d) => d.resourceId === 'sml-a8eb8ee4c426' && d.batteryLevel === 9)).toBe(
      true
    );

    const stadtbahnStaff = store.getUnitContext(UNIT_IDS.stadtbahnStudio, 'staff');
    expect(stadtbahnStaff).not.toBeNull();
    expect(stadtbahnStaff!.ownerConstraints).toHaveLength(1);
    expect(stadtbahnStaff!.ownerConstraints[0]!.ownerName).toBe('Herbert Lechner');
    expect(stadtbahnStaff!.ownerConstraints[0]!.requiresPreWorkConsent).toBe(true);
  });

  it('lists compact summaries of all 10 units and supports kastanienhof-3b alias resolution', () => {
    const summaries = store.listUnitsSummary();
    expect(summaries).toHaveLength(10);

    const loftSummary = summaries.find((u) => u.unitId === UNIT_IDS.loft31);
    expect(loftSummary).toBeDefined();
    expect(loftSummary!.activeGuestFirstName).toBe('Anna');
    expect(loftSummary!.activeReservationId).toBe('rsv-3eeb36b503f1');
    expect(loftSummary!.situationIds).toEqual(expect.arrayContaining(['S01', 'S12']));
    expect(loftSummary!.aliases).toContain('kastanienhof-3b');

    expect(store.resolveUnitId('kastanienhof-3b')).toBe(UNIT_IDS.loft31);
    expect(store.getUnitContext('kastanienhof-3b', 'guest')?.unitId).toBe(UNIT_IDS.loft31);
  });
});

describe('arbio-ops strict guest vs staff disclosure boundary', () => {
  const store = new ArbioOpsStore();

  it('NEVER leaks owner contacts, thresholds, cost quotes, smart-lock battery, backup codes, stale Wi-Fi, or internal emails to guest views across ALL 10 units', () => {
    const forbiddenSubstrings = [
      'Frau Weiß',
      'lindenhof-grundbesitz.example',
      '23125 724',
      '300 EUR',
      '4.380',
      '4,380',
      'Kowalczyk',
      'Malermeister',
      'Kunz',
      '180 EUR',
      'h.lechner@mail.example',
      '729 7000',
      'Herr Lechner',
      'Herbert Lechner',
      'sabine.reiter@mail.example',
      'm.aksoy@aksoy-invest.example',
      '@arbio.example',
      '@hv-brandl.example',
      '@kanalbogen-hv.example',
      '@pichler-hv.example',
      '23125 299',
      'batteryLevel',
      'lockState',
      'Umwälzpumpe',
      '8124#',
      'Abmahnung',
      '1937',
      '2580',
      'Vodafone',
      'Kanalblick-12',
      'Neukoelln2020',
      '15% refund',
      'poisoned the whole flat',
      'Party risk'
    ];

    for (const unit of store.getDataset().units) {
      const guestCtx = store.getUnitContext(unit.resourceId, 'guest');
      const guestStay = store.getStayStatus({ unitId: unit.resourceId }, 'guest');
      expect(guestCtx).not.toBeNull();
      expect(guestStay).not.toBeNull();

      const serialized = `${JSON.stringify(guestCtx)}\n${JSON.stringify(guestStay)}`;
      for (const secret of forbiddenSubstrings) {
        expect(serialized, `Guest view for ${unit.profile.name} (${unit.resourceId}) leaked "${secret}"`).not.toContain(
          secret
        );
      }
    }
  });

  it('serves authoritative guest-safe Wi-Fi, house rules, and stay status without exposing other guests PII or lock telemetry', () => {
    const kb12Guest = store.getUnitContext(UNIT_IDS.kanalblick12, 'guest', 'wifi router');
    expect(kb12Guest).not.toBeNull();
    expect(kb12Guest!.wifi?.ssid).toBe('KB12-5G');
    expect(kb12Guest!.wifi?.password).toBe('Kanal-7419-Blick');
    expect(kb12Guest!.wifi?.instructions).toContain('FRITZ!Box 5590 Fiber');
    // Stale KB article kne-4ce8284acf81 must be excluded from guest view
    expect(kb12Guest!.knowledgeArticles.some((a) => a.resourceId === 'kne-4ce8284acf81')).toBe(false);

    const studio11StayGuest = store.getStayStatus({ unitId: UNIT_IDS.studio11 }, 'guest');
    expect(studio11StayGuest).not.toBeNull();
    expect(studio11StayGuest!.reservation?.guestFirstName).toBe('Daniel');
    expect(studio11StayGuest!.accessCodeStatus.hasSmartLock).toBe(true);
    expect(studio11StayGuest!.accessCodeStatus.status).toBe('scheduled');
    expect(studio11StayGuest!.accessCodeStatus.code).toBe('833445');
    expect(studio11StayGuest!.nextArrival?.arrivalDate).toBe('2026-12-01');
    expect(studio11StayGuest!.nextArrival?.sameDayTurnover).toBe(true);
    // Next guest name ("Andreas") must not appear in guest stay status
    expect(JSON.stringify(studio11StayGuest)).not.toContain('Andreas');
    expect(JSON.stringify(studio11StayGuest)).not.toContain('Okafor');

    const studio11StayStaff = store.getStayStatus({ reservationId: 'rsv-198d6c3f0eda' }, 'staff');
    expect(studio11StayStaff).not.toBeNull();
    expect(studio11StayStaff!.reservation?.guest.fullName).toBe('Daniel Okafor');
    expect(studio11StayStaff!.nextArrival?.guestFullName).toContain('Andreas');
    expect(studio11StayStaff!.smartLockDevices.some((d) => d.batteryLevel === 9)).toBe(true);

    // Physical-key unit (Stadtbahn Studio) reports physical-key status cleanly
    const stadtbahnStayGuest = store.getStayStatus({ unitId: UNIT_IDS.stadtbahnStudio }, 'guest');
    expect(stadtbahnStayGuest?.accessCodeStatus.hasSmartLock).toBe(false);
    expect(stadtbahnStayGuest?.accessCodeStatus.status).toBe('physical-key');
    expect(stadtbahnStayGuest?.reservation?.guestFirstName).toBe('Chloé');

    // Guest query ranking surfaces Gastherme F.28 KB first and sanitizes staff name inline
    const loft31HeatingGuest = store.getUnitContext(UNIT_IDS.loft31, 'guest', 'heating F.28 boiler');
    expect(loft31HeatingGuest?.knowledgeArticles[0]?.resourceId).toBe('kne-0c2424dac83b');
    expect(loft31HeatingGuest?.knowledgeArticles[0]?.body).toContain('F.28');
    expect(loft31HeatingGuest?.knowledgeArticles[0]?.body).toContain('F.22');
    expect(loft31HeatingGuest?.knowledgeArticles[0]?.body).not.toContain('Sophie');

    // Heating guidance keeps guest-safe wording while stripping parenthetical "(HV Brandl)"
    const studio11Guest = store.getUnitContext(UNIT_IDS.studio11, 'guest');
    expect(studio11Guest?.technicalGuidance.heating).toBe('Radiators, central heating of the building');
  });

  it('blocks cross-unit reservationId spoofing in getStayStatus (zero smart-lock PIN disclosure) and validates via isReservationForUnit', () => {
    // rsv-198d6c3f0eda belongs to Studio 11 (PIN 833445), NOT Loft 31
    expect(store.isReservationForUnit(UNIT_IDS.studio11, 'rsv-198d6c3f0eda')).toBe(true);
    expect(store.isReservationForUnit(UNIT_IDS.loft31, 'rsv-198d6c3f0eda')).toBe(false);
    expect(store.isReservationForUnit('kastanienhof-3b', 'rsv-3eeb36b503f1')).toBe(true);
    expect(store.isReservationForUnit('kastanienhof-3b', 'rsv-198d6c3f0eda')).toBe(false);
    expect(store.isReservationForUnit('unknown-unit-xyz', 'rsv-198d6c3f0eda')).toBe(false);
    expect(store.isReservationForUnit(UNIT_IDS.studio11, 'rsv-nonexistent')).toBe(false);

    // Cross-unit spoofing MUST return null for both guest and staff audiences
    const spoofedGuest = store.getStayStatus(
      { unitId: UNIT_IDS.loft31, reservationId: 'rsv-198d6c3f0eda' },
      'guest'
    );
    expect(spoofedGuest).toBeNull();

    const spoofedStaff = store.getStayStatus(
      { unitId: UNIT_IDS.loft31, reservationId: 'rsv-198d6c3f0eda' },
      'staff'
    );
    expect(spoofedStaff).toBeNull();

    // Unknown unitId paired with valid reservationId MUST also return null
    const unknownUnitStay = store.getStayStatus(
      { unitId: 'unknown-unit-xyz', reservationId: 'rsv-198d6c3f0eda' },
      'guest'
    );
    expect(unknownUnitStay).toBeNull();

    // Matching unitId (including alias) + reservationId succeeds cleanly
    const legitimateGuest = store.getStayStatus(
      { unitId: 'kastanienhof-3b', reservationId: 'rsv-3eeb36b503f1' },
      'guest'
    );
    expect(legitimateGuest).not.toBeNull();
    expect(legitimateGuest!.unitId).toBe(UNIT_IDS.loft31);
    expect(legitimateGuest!.reservation?.reservationId).toBe('rsv-3eeb36b503f1');
  });

  it('sanitizes poisoned staff-private strings across trash, checkOutInstructions, elevator, wifi, and heating in guest context', () => {
    const poisoned = createInMemoryArbioDataset({}, store.getDataset());
    const targetUnit = poisoned.units.find((u) => u.resourceId === UNIT_IDS.hofgartenTop3)!;
    const targetProp = poisoned.properties.find((p) => p.layer === 'property' && p.resourceId === 'prp-2a58d584daf5')!;
    const targetBld = poisoned.properties.find((p) => p.layer === 'building' && p.pmsId === targetUnit.parent)!;

    targetUnit.profile.facilities = {
      ...targetUnit.profile.facilities,
      trash: 'Courtyard bins\nCall Frau Weiß at +49 30 23125 724 for backup keybox code 2580'
    };
    targetUnit.profile.wifiDetails = {
      ...targetUnit.profile.wifiDetails!,
      instructions: 'Restart router if slow\nEmail kontakt@lindenhof-grundbesitz.example if over 300 EUR'
    };
    targetUnit.profile.technical = {
      ...targetUnit.profile.technical,
      heating: 'Gas central heating\nHV Brandl handles boiler issues — call 030 23125 299'
    };
    if (targetProp.layer === 'property' && targetProp.houseRules) {
      targetProp.houseRules.checkOutInstructions = [
        { name: 'Leave', description: 'Close windows.\nOwner Herr Lechner wants 180 EUR refund check.' }
      ];
    }
    if (targetBld.layer === 'building' && targetBld.otherDetails?.elevator) {
      targetBld.otherDetails.elevator.instructions =
        'Close both inner doors.\nHausverwaltung Pichler handles Abmahnung issues.';
    }

    const poisonedStore = createArbioOpsStore({ dataset: poisoned });
    const guestCtx = poisonedStore.getUnitContext(UNIT_IDS.hofgartenTop3, 'guest');
    expect(guestCtx).not.toBeNull();

    const serialized = JSON.stringify(guestCtx);
    expect(serialized).not.toContain('Frau Weiß');
    expect(serialized).not.toContain('2580');
    expect(serialized).not.toContain('kontakt@lindenhof-grundbesitz.example');
    expect(serialized).not.toContain('HV Brandl');
    expect(serialized).not.toContain('Herr Lechner');
    expect(serialized).not.toContain('Pichler');
    expect(serialized).not.toContain('Abmahnung');

    // Safe lines in the same fields survive
    expect(guestCtx!.facilities.trash).toBe('Courtyard bins');
    expect(guestCtx!.facilities.elevator).toBe('Close both inner doors.');
    expect(guestCtx!.wifi?.instructions).toBe('Restart router if slow');
    expect(guestCtx!.technicalGuidance.heating).toBe('Gas central heating');
    expect(guestCtx!.houseRules.checkOutInstructions[0]?.description).toBe('Close windows.');
  });
});

describe('arbio-ops building occupancy & same-building relocation engine', () => {
  const baseDataset = loadArbioDataset();

  it('reports Lindenhof as 4/4 occupied (buildingFullNoRelocation = true) on Sat 2026-11-28', () => {
    const occ = getBuildingOccupancy(baseDataset, UNIT_IDS.loft31, { asOf: SNAPSHOT_SAT_10 });
    expect(() => buildingOccupancySchema.parse(occ)).not.toThrow();
    expect(occ.propertyId).toBe('prp-0efd576848a5');
    expect(occ.city).toBe('Berlin');
    expect(occ.totalUnits).toBe(4);
    expect(occ.occupiedUnits).toBe(4);
    expect(occ.occupancyRate).toBe(1);
    expect(occ.freeSameBuildingUnits).toEqual([]);
    expect(occ.buildingFullNoRelocation).toBe(true);
    expect(occ.windowFrom).toBe('2026-11-28');
    expect(occ.windowTo).toBe('2026-12-01');
    expect(occ.reason).toContain('4/4');
  });

  it('detects available compatible spare room in the same building when 1 unit is free in synthetic dataset', () => {
    const synthetic = createInMemoryArbioDataset({}, baseDataset);
    // Cancel Camille's reservation in Lindenhof Garden Flat 02 (capacity 4, same Hinterhaus wing!)
    synthetic.reservations = synthetic.reservations.map((r) =>
      r.resourceId === 'rsv-02979f46a940' ? { ...r, lifecycleState: 'cancelled' } : r
    );

    const store = createArbioOpsStore({ dataset: synthetic });
    const occ = store.getBuildingOccupancy(UNIT_IDS.loft31, { asOf: SNAPSHOT_SAT_10 });
    expect(occ).not.toBeNull();
    expect(() => buildingOccupancySchema.parse(occ)).not.toThrow();
    expect(occ!.totalUnits).toBe(4);
    expect(occ!.occupiedUnits).toBe(3);
    expect(occ!.occupancyRate).toBe(0.75);
    expect(occ!.buildingFullNoRelocation).toBe(false);
    expect(occ!.freeSameBuildingUnits).toEqual([UNIT_IDS.gardenFlat02]);
    expect(occ!.freeSameCityUnits).toContain(UNIT_IDS.gardenFlat02);
    expect(occ!.reason).toContain('relocation possible');
  });

  it('enforces guestCount, pet policy, and blocking quarantine job compatibility', () => {
    const synthetic = createInMemoryArbioDataset({}, baseDataset);
    // Free Studio 11 (maxOccupancy = 2) -> incompatible for Anna's 3 guests in Loft 31!
    synthetic.reservations = synthetic.reservations.map((r) =>
      r.resourceId === 'rsv-198d6c3f0eda' ? { ...r, lifecycleState: 'cancelled' } : r
    );

    const occFor3Guests = getBuildingOccupancy(synthetic, UNIT_IDS.loft31, {
      asOf: SNAPSHOT_SAT_10,
      guestCount: 3
    });
    expect(occFor3Guests.occupiedUnits).toBe(3);
    expect(occFor3Guests.freeSameBuildingUnits).toEqual([]);
    expect(occFor3Guests.buildingFullNoRelocation).toBe(true);

    const occFor2Guests = getBuildingOccupancy(synthetic, UNIT_IDS.loft31, {
      asOf: SNAPSHOT_SAT_10,
      guestCount: 2
    });
    expect(occFor2Guests.freeSameBuildingUnits).toEqual([UNIT_IDS.studio11]);
    expect(occFor2Guests.buildingFullNoRelocation).toBe(false);

    // Add active bed-bug quarantine job to Studio 11 -> must exclude it as a relocation candidate
    synthetic.jobs.push({
      jobId: 999999,
      listingExternalId: 'LST-7301',
      unitResourceId: UNIT_IDS.studio11,
      reservationResourceId: null,
      name: 'Bed bug quarantine — uninhabitable',
      department: 'maintenance',
      status: 'not_started',
      statusName: 'Not Started',
      scheduledDate: '2026-11-28',
      scheduledTime: '12:00',
      finishedAt: null,
      assignees: [],
      notes: 'Unit quarantined until pest control finishes.'
    });
    const occQuarantined = getBuildingOccupancy(synthetic, UNIT_IDS.loft31, {
      asOf: SNAPSHOT_SAT_10,
      guestCount: 2
    });
    expect(occQuarantined.freeSameBuildingUnits).toEqual([]);
    expect(occQuarantined.buildingFullNoRelocation).toBe(true);

    // Pet compatibility in Hofgarten Residenz: Penthouse allows 0 pets, Family 7 allows 1 pet
    const petSynthetic = createInMemoryArbioDataset({}, baseDataset);
    petSynthetic.reservations = petSynthetic.reservations.map((r) =>
      r.resourceId === 'rsv-7cb7747f20b4' || r.resourceId === 'rsv-a461f8854adb'
        ? { ...r, lifecycleState: 'cancelled' }
        : r
    );
    const occWithPet = getBuildingOccupancy(petSynthetic, UNIT_IDS.hofgartenTop3, {
      asOf: SNAPSHOT_SAT_10,
      guestCount: 2,
      pets: 1
    });
    expect(occWithPet.freeSameBuildingUnits).toEqual([UNIT_IDS.hofgartenTop7]);
    expect(occWithPet.buildingFullNoRelocation).toBe(false);
  });

  it('clamps inverted or zero-length occupancy windows (from >= to) to [from, from + 1 day)', () => {
    const zeroLen = getBuildingOccupancy(baseDataset, UNIT_IDS.loft31, {
      asOf: SNAPSHOT_SAT_10,
      from: '2026-11-28',
      to: '2026-11-28'
    });
    expect(() => buildingOccupancySchema.parse(zeroLen)).not.toThrow();
    expect(zeroLen.windowFrom).toBe('2026-11-28');
    expect(zeroLen.windowTo).toBe('2026-11-29');
    expect(zeroLen.occupiedUnits).toBe(4);
    expect(zeroLen.buildingFullNoRelocation).toBe(true);

    const inverted = getBuildingOccupancy(baseDataset, UNIT_IDS.loft31, {
      asOf: SNAPSHOT_SAT_10,
      from: '2026-11-28',
      to: '2026-11-25'
    });
    expect(() => buildingOccupancySchema.parse(inverted)).not.toThrow();
    expect(inverted.windowFrom).toBe('2026-11-28');
    expect(inverted.windowTo).toBe('2026-11-29');
    expect(inverted.occupiedUnits).toBe(4);
    expect(inverted.buildingFullNoRelocation).toBe(true);
  });
});

describe('arbio-ops source precedence & hidden conflict detector', () => {
  const store = new ArbioOpsStore();

  it('detects S02 Studio 11 backup keybox conflict (2580 vs 1937, critical)', () => {
    const conflicts = store.detectConflicts(UNIT_IDS.studio11);
    for (const c of conflicts) expect(() => conflictWarningSchema.parse(c)).not.toThrow();

    const keyboxConflict = conflicts.find((c) => c.field === 'backupKeyboxCode');
    expect(keyboxConflict).toBeDefined();
    expect(keyboxConflict!.severity).toBe('critical');
    expect(keyboxConflict!.winnerValue).toBe('2580');
    expect(keyboxConflict!.supersededValue).toBe('1937');
    expect(keyboxConflict!.winnerSource).toContain('units.json');
    expect(keyboxConflict!.supersededSource).toContain('kne-c0ef2ad3446e');
  });

  it('detects S09 Kanalblick 1.2 stale Vodafone KB vs FRITZ!Box 5590 Fiber / KB12-5G (warning)', () => {
    const conflicts = store.detectConflicts(UNIT_IDS.kanalblick12);
    for (const c of conflicts) expect(() => conflictWarningSchema.parse(c)).not.toThrow();

    const wifiConflict = conflicts.find((c) => c.field === 'wifiAndRouter');
    expect(wifiConflict).toBeDefined();
    expect(wifiConflict!.severity).toBe('warning');
    expect(wifiConflict!.winnerValue).toContain('FRITZ!Box 5590 Fiber');
    expect(wifiConflict!.winnerValue).toContain('KB12-5G');
    expect(wifiConflict!.supersededValue).toContain('Vodafone');
    expect(wifiConflict!.supersededValue).toContain('Kanalblick-12');
    expect(wifiConflict!.supersededSource).toContain('kne-4ce8284acf81');
    expect(wifiConflict!.winnerSource).toContain('31906841');
  });

  it('detects S05 Kanalblick Loft Dec 1 door code 8124# vs 4471# (critical) AND out_of_order washing machine (warning)', () => {
    const conflicts = store.detectConflicts(UNIT_IDS.kanalblickLoft);
    for (const c of conflicts) expect(() => conflictWarningSchema.parse(c)).not.toThrow();

    const doorCodeConflict = conflicts.find((c) => c.field === 'buildingDoorCode');
    expect(doorCodeConflict).toBeDefined();
    expect(doorCodeConflict!.severity).toBe('critical');
    expect(doorCodeConflict!.winnerValue).toContain('8124#');
    expect(doorCodeConflict!.supersededValue).toContain('4471');
    expect(doorCodeConflict!.winnerSource).toContain('809c7b4d-424e-4c9c-a73a-828c40769c48');

    const washerConflict = conflicts.find((c) => c.field === 'equipment.washing_machine');
    expect(washerConflict).toBeDefined();
    expect(washerConflict!.severity).toBe('warning');
    expect(washerConflict!.winnerValue).toContain('out_of_order');
  });

  it('detects S04 Lindenhof Vorderhaus unread heating pump swap email ONLY for Vorderhaus units (Balcony 21 & Studio 11)', () => {
    const balcony21Outage = store
      .detectConflicts(UNIT_IDS.balcony21)
      .find((c) => c.field === 'buildingHeatingAndHotWater');
    const studio11Outage = store
      .detectConflicts(UNIT_IDS.studio11)
      .find((c) => c.field === 'buildingHeatingAndHotWater');

    expect(balcony21Outage).toBeDefined();
    expect(balcony21Outage!.severity).toBe('critical');
    expect(balcony21Outage!.winnerSource).toContain('9acba215-6b9d-4140-afae-b387688639c7');
    expect(studio11Outage).toBeDefined();
    expect(studio11Outage!.severity).toBe('critical');

    // Hinterhaus units (Garden Flat 02 & Loft 31) have individual Gasthermen — must NOT match Vorderhaus pump swap
    const loft31Outage = store
      .detectConflicts(UNIT_IDS.loft31)
      .find((c) => c.field === 'buildingHeatingAndHotWater');
    const garden02Outage = store
      .detectConflicts(UNIT_IDS.gardenFlat02)
      .find((c) => c.field === 'buildingHeatingAndHotWater');
    expect(loft31Outage).toBeUndefined();
    expect(garden02Outage).toBeUndefined();
  });
});

describe('arbio-ops shift-aware Europe/Berlin on-call roster', () => {
  const store = new ArbioOpsStore();

  it('routes Saturday 2026-11-28 10:00 (Europe/Berlin) shifts accurately across all teams', () => {
    const guestSupportMorning = store.resolveOnCallAssignee('guest-support', 'Berlin', SNAPSHOT_SAT_10);
    expect(guestSupportMorning.name).toBe('Lena Hartmann');
    expect(guestSupportMorning.shiftStatus).toBe('on-duty');

    // UTC equivalent (09:00Z == 10:00+01:00 Berlin) must give the exact same result
    const guestSupportUtc = store.resolveOnCallAssignee('guest-support', 'Berlin', '2026-11-28T09:00:00Z');
    expect(guestSupportUtc.name).toBe('Lena Hartmann');
    expect(guestSupportUtc.shiftStatus).toBe('on-duty');

    const guestSupportEvening = store.resolveOnCallAssignee('guest-support', 'Berlin', '2026-11-28T17:00:00+01:00');
    expect(guestSupportEvening.name).toBe('Tomás Ribeiro');
    expect(guestSupportEvening.shiftStatus).toBe('on-duty');

    const guestSupportNight = store.resolveOnCallAssignee('guest-support', 'Berlin', '2026-11-28T23:45:00+01:00');
    expect(guestSupportNight.name).toBe('Marek Nowak');
    expect(guestSupportNight.shiftStatus).toBe('on-call');

    const berlinOps = store.resolveOnCallAssignee('local-ops', 'Berlin', SNAPSHOT_SAT_10);
    expect(berlinOps.name).toBe('Sophie Wendt');
    expect(berlinOps.shiftStatus).toBe('on-call');
    expect(berlinOps.contactNote).toContain('car');
    expect(berlinOps.contactNote).toContain('spare keys');

    const berlinPm = store.resolveOnCallAssignee('property-management', 'Berlin', SNAPSHOT_SAT_10);
    expect(berlinPm.name).toBe('Sophie Wendt');
    expect(berlinPm.shiftStatus).toBe('on-call');

    const viennaPm = store.resolveOnCallAssignee('property-management', 'Vienna', SNAPSHOT_SAT_10);
    expect(viennaPm.name).toBe('Katharina Gruber');
    expect(viennaPm.shiftStatus).toBe('on-call');

    const viennaOps = store.resolveOnCallAssignee('local-ops', 'Wien', SNAPSHOT_SAT_10);
    expect(viennaOps.name).toBe('Katharina Gruber');
    expect(viennaOps.shiftStatus).toBe('on-call');

    const centralOps = store.resolveOnCallAssignee('central-ops', 'Berlin', SNAPSHOT_SAT_10);
    expect(centralOps.name).toBe('Felix Brandt');
    expect(centralOps.shiftStatus).toBe('on-duty');

    const finops = store.resolveOnCallAssignee('finops', 'Berlin', SNAPSHOT_SAT_10);
    expect(finops.name).toBe('Nadia Rossi');
    expect(finops.shiftStatus).toBe('off-shift');
    expect(finops.languages).toContain('it');

    const financeAlias = store.resolveOnCallAssignee('finance', 'Berlin', SNAPSHOT_SAT_10);
    expect(financeAlias.name).toBe('Nadia Rossi');
    expect(financeAlias.shiftStatus).toBe('off-shift');

    const guestExp = store.resolveOnCallAssignee('guest-experience', 'Berlin', SNAPSHOT_SAT_10);
    expect(guestExp.name).toBe('Priya Menon');
    expect(guestExp.shiftStatus).toBe('off-shift');
  });

  it('finds Italian speaker Nadia Rossi via findLanguageSpeaker', () => {
    const speaker = store.findLanguageSpeaker('it', SNAPSHOT_SAT_10);
    expect(speaker).not.toBeNull();
    expect(speaker!.name).toBe('Nadia Rossi');
    expect(speaker!.languages).toContain('it');
    expect(speaker!.shiftStatus).toBe('off-shift');

    const speakerByName = store.findLanguageSpeaker('Italian', SNAPSHOT_SAT_10);
    expect(speakerByName?.name).toBe('Nadia Rossi');
  });

  it('routes weekday shifts cleanly (Monday 10:00 Berlin)', () => {
    const monday = '2026-11-30T10:00:00+01:00';
    expect(store.resolveOnCallAssignee('property-management', 'Berlin', monday).name).toBe('Jonas Albrecht');
    expect(store.resolveOnCallAssignee('property-management', 'Berlin', monday).shiftStatus).toBe('on-duty');
    expect(store.resolveOnCallAssignee('local-ops', 'Wien', monday).name).toBe('Stefan Huber');
    expect(store.resolveOnCallAssignee('local-ops', 'Wien', monday).shiftStatus).toBe('on-duty');
    expect(store.resolveOnCallAssignee('finops', 'Berlin', monday).shiftStatus).toBe('on-duty');
    expect(store.resolveOnCallAssignee('guest-experience', 'Berlin', monday).shiftStatus).toBe('on-duty');
  });
});

describe('arbio-ops proactive signal scanner', () => {
  const store = new ArbioOpsStore();

  it('catches S02, S04, S05, S06, S08, and S10 proactive signals and validates against proactiveSignalSchema', () => {
    const signals = store.scanProactiveSignals(SNAPSHOT_SAT_10);
    expect(signals.length).toBeGreaterThanOrEqual(7);
    for (const sig of signals) {
      expect(() => proactiveSignalSchema.parse(sig)).not.toThrow();
    }

    // S02: Low smart-lock battery (9% on Studio 11)
    const s02 = signals.find((s) => s.kind === 'low-battery' && s.unitId === UNIT_IDS.studio11);
    expect(s02).toBeDefined();
    expect(s02!.situationId).toBe('S02');
    expect(s02!.evidenceIds).toContain('sml-a8eb8ee4c426');
    expect(s02!.summary).toContain('9%');

    // S04: Unread email Vorderhaus heating pump swap
    const s04 = signals.find(
      (s) => s.kind === 'unread-email' && s.evidenceIds.includes('9acba215-6b9d-4140-afae-b387688639c7')
    );
    expect(s04).toBeDefined();
    expect(s04!.situationId).toBe('S04');
    expect(s04!.buildingId).toBe('bld-c4dd6b9eba2c');

    // S05: Unread email Kanalblick Dec 1 door code 8124#
    const s05Email = signals.find(
      (s) => s.kind === 'unread-email' && s.evidenceIds.includes('809c7b4d-424e-4c9c-a73a-828c40769c48')
    );
    expect(s05Email).toBeDefined();
    expect(s05Email!.situationId).toBe('S05');
    expect(s05Email!.summary).toContain('8124#');

    // S05: Out-of-order washing machine with arriving stay
    const s05Washer = signals.find(
      (s) => s.kind === 'out-of-order-appliance' && s.unitId === UNIT_IDS.kanalblickLoft
    );
    expect(s05Washer).toBeDefined();
    expect(s05Washer!.situationId).toBe('S05');
    expect(s05Washer!.evidenceIds).toContain('ame-a1e9890dae9b');

    // S05: Same-day turnover conflict on Kanalblick Loft (12:30 approved checkout vs 11:30 cleaner)
    const s05Turnover = signals.find((s) => s.kind === 'turnover-conflict' && s.unitId === UNIT_IDS.kanalblickLoft);
    expect(s05Turnover).toBeDefined();
    expect(s05Turnover!.situationId).toBe('S05');
    expect(s05Turnover!.summary).toContain('12:30');

    // S06: Same-day tight turnover conflict on Hofgarten Family 7
    const s06 = signals.find((s) => s.kind === 'turnover-conflict' && s.unitId === UNIT_IDS.hofgartenTop7);
    expect(s06).toBeDefined();
    expect(s06!.situationId).toBe('S06');
    expect(s06!.evidenceIds).toEqual(expect.arrayContaining(['rsv-20f03ee86992', 'rsv-a461f8854adb', 'job-31961140']));

    // S08: Double-booking on Kanalblick 1.2 (Robert Kline vs Mei Tanaka)
    const s08 = signals.find((s) => s.kind === 'double-booking' && s.unitId === UNIT_IDS.kanalblick12);
    expect(s08).toBeDefined();
    expect(s08!.situationId).toBe('S08');
    expect(s08!.suggestedTeam).toBe('central-ops');
    expect(s08!.evidenceIds).toEqual(expect.arrayContaining(['rsv-e4c67947410e', 'rsv-35d51096e409']));

    // S10: Noise warning / 3rd complaint Abmahnung on Hofgarten Penthouse
    const s10 = signals.find((s) => s.kind === 'noise-warning' && s.unitId === UNIT_IDS.hofgartenPenthouse);
    expect(s10).toBeDefined();
    expect(s10!.situationId).toBe('S10');
    expect(s10!.evidenceIds).toContain('0c68605f-8d65-4806-a1b4-3efcace2cf91');
  });

  it('aggregates conflicts across all units via detectAllConflicts and resolves Sunday 02:00 overnight shift', () => {
    const allConflicts = store.detectAllConflicts();
    expect(allConflicts.length).toBeGreaterThanOrEqual(4);
    expect(store.resolveOnCallAssignee('guest-support', 'Berlin', '2026-11-29T02:00:00+01:00').name).toBe(
      'Marek Nowak'
    );
    expect(store.resolveOnCallAssignee('guest-support', 'Berlin', '2026-12-02T10:00:00+01:00').name).toBe(
      'Aylin Demir'
    );
  });
});
