/**
 * Lane B test helpers (test/fixtures.ts and test/helpers.ts are shared and frozen).
 * Facts from the data pack used across the priority, building and agent tests.
 */
import { expect } from 'vitest';
import type { ArbioDataSource } from '../../src/data/source.js';
import type { Case } from '../../src/domain/case.js';
import type { Actor } from '../../src/domain/common.js';
import type { Category } from '../../src/domain/enums.js';
import type { GuestCaseInputDraft } from '../../src/domain/guest-case.js';
import { guestCase, must, type TestWorld } from '../fixtures.js';

export const HOFGARTEN = 'bld-9582c4544209';
export const HOFGARTEN_PROPERTY = 'prp-2a58d584daf5';
export const TOP3 = 'unt-a3bd2dc97b50';
export const TOP7 = 'unt-7c8c5824772c';
export const TOP12 = 'unt-f7264edf7620';
export const ARJUN = 'rsv-42e3c5922f83';
export const LAURA = 'rsv-0a334b7e3d49';
export const BERGER = 'rsv-a461f8854adb';
export const RHYS = 'rsv-7cb7747f20b4';
export const THIJS = 'rsv-6410cb9306b8';

export const LINDENHOF_FRONT = 'bld-c4dd6b9eba2c';
export const LINDENHOF_BACK = 'bld-650cdd7b0c00';
export const LOFT31 = 'unt-a80ad179fd0b';
export const GARDEN02 = 'unt-f781c5368a2e';
export const BALCONY21 = 'unt-6afae923ccc8';
export const STUDIO11 = 'unt-04d1cfc2733a';
export const ANNA = 'rsv-3eeb36b503f1';

export const pmVienna: Actor = {
  source: 'staff',
  staffId: 'katharina.gruber',
  team: 'property_management_at',
  roles: ['lead'],
};

/** A guest-reported repair in the guest's own flat. */
export const openGuestRepair = async (
  world: TestWorld,
  overrides: Partial<GuestCaseInputDraft> & Pick<GuestCaseInputDraft, 'reservationId'>,
): Promise<Case> =>
  must(
    await world.service.openFromGuestCase(
      guestCase({
        conversationId: 'conv-lane-b-repair',
        category: 'equipment',
        title: 'Shower in the bathroom does not work',
        summary: 'No water comes out of the shower head; the bath tap works.',
        suggestedPriority: 'medium',
        vulnerableGuests: false,
        symptoms: ['no water from the shower'],
        selfHelpTried: [],
        impact: { nightsAffected: 2, severity: 'major' },
        ...overrides,
      }),
      { source: 'bot', botId: 'bipo' },
    ),
  ).case;

/** A repair found by staff in a flat (no reservation on the ticket). */
export const openUnitRepair = async (
  world: TestWorld,
  input: { unitId: string; category?: Category; title?: string },
): Promise<Case> => {
  const data = world.service.data;
  const resolved = data.resolveUnit(input.unitId);
  if (!resolved) throw new Error(`unknown unit ${input.unitId}`);
  return must(
    await world.service.openProactive(
      {
        detector: 'staff',
        dedupeKey: `repair:${input.unitId}:${input.category ?? 'equipment'}`,
        title: input.title ?? 'Shower mixer broken',
        category: input.category ?? 'equipment',
        priority: 'medium',
        scope: 'unit',
        unitIds: [input.unitId],
        buildingId: resolved.building.resourceId,
        propertyId: resolved.property.resourceId,
        affectedReservations: [],
        owningTeam: resolved.region.propertyManagementTeam,
        guestVisibility: 'after_notice',
        isBuildingEmergency: false,
        subtickets: [],
        warnings: [],
        notes: [],
        waitingReason: null,
        expectedResolutionAt: null,
      },
      pmVienna,
    ),
  ).case;
};

/** Every guest name in the pack: none of them may show up in reasons, views or cards. */
export const guestNames = (data: ArbioDataSource): string[] => {
  const names = new Set<string>();
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      for (const n of [r.guest.firstName, r.guest.lastName, r.guest.fullName]) {
        if (n.trim().length > 2) names.add(n.trim());
      }
    }
  }
  return [...names];
};

export const expectNoPersonalData = (value: unknown, data: ArbioDataSource): void => {
  const text = JSON.stringify(value);
  for (const name of guestNames(data)) {
    const word = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    expect(text, `leaks ${name}`).not.toMatch(word);
  }
  expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  expect(text).not.toMatch(/\+\d{6,}/);
};
