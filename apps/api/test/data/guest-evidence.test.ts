import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContextService } from '../../src/context/index.js';
import { sourceIdOf } from '../../src/data/import/ids.js';
import { placeholderPattern } from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import { evidence, sources } from '../../src/db/evidence-schema.js';
import {
  guestCtx,
  importedDatabase,
  rawPackFile,
  SNAPSHOT,
  staffCtx,
  TENANT,
} from '../evidence/fixture.js';

describe('guest-visible unit & property evidence (units_guest, properties_guest)', () => {
  let database: Database;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
  });
  afterAll(() => database.close());

  it('emits units_guest and properties_guest with visibility=guest, aiEligible=true and zero duplicate chunks', async () => {
    const unitGuestSources = await database.db
      .select()
      .from(sources)
      .where(and(eq(sources.tenantId, TENANT), eq(sources.recordTable, 'units_guest')));
    expect(unitGuestSources).toHaveLength(10);
    for (const s of unitGuestSources) {
      expect(s.visibility).toBe('guest');
      expect(s.aiEligible).toBe(true);
      expect(s.sourceType).toBe('unit');
    }

    const propGuestSources = await database.db
      .select()
      .from(sources)
      .where(and(eq(sources.tenantId, TENANT), eq(sources.recordTable, 'properties_guest')));
    expect(propGuestSources.length).toBeGreaterThan(0);
    for (const s of propGuestSources) {
      expect(s.visibility).toBe('guest');
      expect(s.aiEligible).toBe(true);
      expect(s.sourceType).toBe('property');
    }

    // Staff-only `units` and `properties` sources must not re-emit guest chunks (no duplicates).
    const staffUnitChunks = await database.db
      .select({ path: evidence.path, visibility: evidence.visibility })
      .from(evidence)
      .innerJoin(
        sources,
        and(eq(sources.tenantId, evidence.tenantId), eq(sources.id, evidence.sourceId)),
      )
      .where(and(eq(sources.tenantId, TENANT), eq(sources.recordTable, 'units')));
    expect(staffUnitChunks.some((c) => c.visibility === 'guest')).toBe(false);

    const staffPropChunks = await database.db
      .select({ path: evidence.path, visibility: evidence.visibility })
      .from(evidence)
      .innerJoin(
        sources,
        and(eq(sources.tenantId, evidence.tenantId), eq(sources.id, evidence.sourceId)),
      )
      .where(and(eq(sources.tenantId, TENANT), eq(sources.recordTable, 'properties')));
    expect(staffPropChunks.some((c) => c.visibility === 'guest')).toBe(false);
  });

  it('returns unit profile, check-in/out times, Wi-Fi SSID, house FAQs and house rules for role=guest without leaking any secret', async () => {
    const svc = createContextService({ db: database.db, now: () => SNAPSHOT });
    // rsv-198d6c3f0eda stays in unt-04d1cfc2733a (Lindenhof Studio 11, SSID: Lindenhof-11).
    const ctx = guestCtx('rsv-198d6c3f0eda');

    const ranked = await svc.rankEvidence(
      ctx,
      { query: { anchors: { reservationIds: ['rsv-198d6c3f0eda'] } } },
      { limit: 30 },
    );
    const unitGuestId = sourceIdOf(TENANT, 'units_guest', 'unt-04d1cfc2733a');
    const propGuestId = sourceIdOf(TENANT, 'properties_guest', 'prp-0efd576848a5');
    const unitItems = ranked.data.filter((i) => i.sourceId === unitGuestId);
    expect(unitItems.length).toBeGreaterThanOrEqual(4);

    const combined = ranked.data.map((i) => `${i.title}\n${i.excerpt}`).join('\n');
    expect(combined).toContain('Lindenhof Studio 11');
    expect(combined).toContain('network name (SSID): Lindenhof-11');
    expect(combined).toMatch(/Check-in time: from \d{2}:\d{2}/);
    expect(combined).toMatch(/Check-out time: until \d{2}:\d{2}/);
    expect(combined).toContain('Hot water takes long');
    expect(ranked.data.some((i) => i.sourceId === propGuestId)).toBe(true);

    // Guest can also open their unit & property guest sources directly.
    const unitSource = await svc.getSource(ctx, unitGuestId);
    expect(unitSource.source.visibility).toBe('guest');
    const propSource = await svc.getSource(ctx, propGuestId);
    expect(propSource.source.visibility).toBe('guest');

    // Never expose raw Wi-Fi passwords, door codes, lockbox PINs, or secret placeholders in units_guest / properties_guest.
    const rawUnits =
      rawPackFile<
        {
          resourceId: string;
          profile: { wifiDetails?: { password?: string | null } | null };
        }[]
      >('units.json');
    const rawLocks = rawPackFile<{ accessCodes: { code: string }[] }>('smart_locks.json');
    const passwords = rawUnits
      .map((u) => u.profile.wifiDetails?.password)
      .filter((p): p is string => Boolean(p));
    const codes = rawLocks.accessCodes.map((c) => c.code);

    const allGuestGuideRows = await database.db
      .select({ excerpt: evidence.excerpt, title: evidence.title })
      .from(evidence)
      .innerJoin(
        sources,
        and(eq(sources.tenantId, evidence.tenantId), eq(sources.id, evidence.sourceId)),
      )
      .where(and(eq(sources.tenantId, TENANT), eq(sources.visibility, 'guest')));
    const guideOnlyRows = await database.db
      .select({ excerpt: evidence.excerpt, content: sources.content })
      .from(evidence)
      .innerJoin(
        sources,
        and(eq(sources.tenantId, evidence.tenantId), eq(sources.id, evidence.sourceId)),
      )
      .where(and(eq(sources.tenantId, TENANT), eq(sources.recordTable, 'units_guest')));

    const allText = allGuestGuideRows.map((r) => `${r.title}\n${r.excerpt}`).join('\n');
    for (const pw of passwords) expect(allText).not.toContain(pw);
    for (const code of codes) expect(allText).not.toContain(code);
    for (const row of guideOnlyRows) {
      expect(row.excerpt).not.toMatch(placeholderPattern());
      expect(JSON.stringify(row.content)).not.toMatch(placeholderPattern());
    }

    // Staff retrieve still sees both staff unit notes and guest unit facts without duplicates.
    const staffHits = await svc.retrieve(staffCtx(), {
      anchors: { unitIds: ['unt-04d1cfc2733a'] },
      text: 'wifi Lindenhof-11',
      limit: 20,
    });
    expect(staffHits.some((h) => h.item.sourceId === unitGuestId)).toBe(true);
  });
});
