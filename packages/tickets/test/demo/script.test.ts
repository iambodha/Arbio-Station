import { describe, expect, it } from 'vitest';
import { loadArbioPack } from '../../src/data/load.js';
import {
  DEMO_BOOTSTRAP,
  DEMO_ENABLED_CONDITIONALS,
  DEMO_EVENT_MAP,
  DEMO_SITUATIONS,
  type DemoIntake,
} from '../../src/demo/script.js';
import { GuestCaseInputSchema } from '../../src/domain/guest-case.js';
import { ExternalEventInputSchema, IntentSchema } from '../../src/domain/intent.js';
import { situationEvents } from '../../src/simulation/harness.js';
import { DATA_DIR, packData } from '../helpers.js';

const all = (): DemoIntake[] => [...DEMO_BOOTSTRAP, ...Object.values(DEMO_EVENT_MAP).flat()];

describe('demo script (Phase 3)', () => {
  it('every payload passes the real intake schemas', () => {
    for (const item of all()) {
      if (item.kind === 'guest_case')
        expect(GuestCaseInputSchema.safeParse(item.payload).success).toBe(true);
      if (item.kind === 'intent') expect(IntentSchema.safeParse(item.payload).success).toBe(true);
      if (item.kind === 'external_event') {
        expect(ExternalEventInputSchema.safeParse(item.payload).success).toBe(true);
      }
    }
  });

  it('maps every non-conditional event of the covered situations, and the enabled conditionals', async () => {
    const data = await packData();
    const events = situationEvents(data, DEMO_SITUATIONS);
    const needed = events.filter(
      (e) => !e.conditional || DEMO_ENABLED_CONDITIONALS.includes(e.key),
    );
    expect(needed.map((e) => e.key).filter((k) => !(k in DEMO_EVENT_MAP))).toEqual([]);
    for (const key of DEMO_ENABLED_CONDITIONALS) {
      expect(events.find((e) => e.key === key)?.conditional, key).toBe(true);
    }
  });

  it('contains no personal data and no access codes', async () => {
    const data = await packData();
    const text = JSON.stringify(all());
    expect(text).not.toMatch(/@|\+\d{2} ?\d{3}/);
    const pack = await loadArbioPack(DATA_DIR);
    const secrets = [
      ...pack.smartLocks.accessCodes.map((c) => c.code),
      ...pack.units
        .map(
          (u) =>
            (u.profile as { wifiDetails?: { password?: string } | null }).wifiDetails?.password,
        )
        .filter((p): p is string => typeof p === 'string'),
      '2580',
      '1937',
      '3307',
      '4471',
      '8124',
    ];
    for (const secret of secrets)
      expect(text, 'access secret in demo script').not.toContain(secret);
    for (const r of data.situations().flatMap((s) => s.refs.reservationResourceIds ?? [])) {
      const guest = data.reservation(r)?.guest;
      if (guest) expect(text).not.toContain(guest.lastName);
    }
    for (const word of ['Weiß', 'Reiter', 'Lechner', 'Sophie', 'Dario', 'Olena', 'Marek']) {
      expect(text).not.toContain(word);
    }
  });

  it('ids are unique (idempotency keys)', () => {
    const ids = all().flatMap((i) =>
      i.kind === 'guest_case'
        ? [i.payload.extractionId]
        : i.kind === 'intent'
          ? [i.payload.intentId]
          : i.kind === 'external_event'
            ? [i.payload.eventId]
            : [],
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
