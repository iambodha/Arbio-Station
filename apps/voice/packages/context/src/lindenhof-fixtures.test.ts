import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionSnapshot, SourceReference } from '@arbio-station/voice-contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildLocalGuidance,
  createContextRepository,
  type ArbioStationContextRepository
} from './index.js';
import { fixtureFileSchema } from './model.js';

const LOFT_31 = 'unt-a80ad179fd0b';
const BALCONY_21 = 'unt-6afae923ccc8';
const STUDIO_11 = 'unt-04d1cfc2733a';
const GARDEN_02 = 'unt-f781c5368a2e';

const LINDENHOF_FIXTURE_FILES = [
  'house-guide-lindenhof-loft-31.fixture.json',
  'history-resolutions-lindenhof-loft-31.fixture.json',
  'house-guide-lindenhof-balcony-21.fixture.json',
  'house-guide-lindenhof-studio-11.fixture.json',
  'house-guide-lindenhof-garden-02.fixture.json'
] as const;

function sessionFor(unitId: string): SessionSnapshot {
  return {
    id: `session-${unitId}`,
    unitId,
    createdAt: '2026-11-28T10:00:00.000Z',
    status: 'active',
    mode: 'ai',
    modeEpoch: 1,
    version: 1,
    language: 'en',
    humanLanguage: 'de',
    transport: 'local',
    participants: [],
    transcript: [],
    cards: [],
    gaps: [],
    providers: [],
    demo: true
  };
}

function guidanceFor(unitId: string, text: string, sources: SourceReference[]) {
  return buildLocalGuidance({
    session: sessionFor(unitId),
    role: 'guest',
    text,
    sources
  });
}

describe('Lindenhof fixtures', () => {
  let dataDir: string;
  let repositories: ArbioStationContextRepository[];

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'arbio-station-lindenhof-test-'));
    repositories = [];
  });

  afterEach(async () => {
    await Promise.all(repositories.map(repository => repository.close().catch(() => undefined)));
    await rm(dataDir, { recursive: true, force: true });
  });

  async function repository(): Promise<ArbioStationContextRepository> {
    const created = await createContextRepository({ dataDir });
    repositories.push(created);
    return created;
  }

  it('validates every Lindenhof fixture against fixtureFileSchema and keeps staff-private data out of guest house guides', async () => {
    const fixturesDir = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
    const forbiddenHouseTerms = [
      '1937',
      'grundbesitz',
      'frau weiß',
      'brandl',
      'kowalczyk',
      'jonas albrecht',
      'sophie wendt',
      'malermeister kunz',
      '300 eur',
      '180 eur',
      '+49 30 23125',
      '030 23125',
      '29.07.2026',
      'battery',
      '15% refund',
      'moreau'
    ];

    for (const fileName of LINDENHOF_FIXTURE_FILES) {
      const raw = await readFile(path.join(fixturesDir, fileName), 'utf8');
      const parsed = fixtureFileSchema.safeParse(JSON.parse(raw));
      expect(parsed.success, `schema failure in ${fileName}`).toBe(true);

      if (fileName.startsWith('house-guide-')) {
        const lower = raw.toLowerCase();
        for (const forbidden of forbiddenHouseTerms) {
          expect(lower, `${fileName} must not leak staff-private term "${forbidden}"`).not.toContain(forbidden);
        }
      }
    }
  });

  it('indexes all four Lindenhof units alongside demo-unit-01 and kastanienhof-3b', async () => {
    const repo = await repository();

    const allRegistry = await repo.getSourceRegistry();
    const indexedUnits = new Set(allRegistry.map(entry => entry.unitId));
    expect(indexedUnits.has(LOFT_31)).toBe(true);
    expect(indexedUnits.has(BALCONY_21)).toBe(true);
    expect(indexedUnits.has(STUDIO_11)).toBe(true);
    expect(indexedUnits.has(GARDEN_02)).toBe(true);
    expect(indexedUnits.has('demo-unit-01')).toBe(true);
    expect(indexedUnits.has('kastanienhof-3b')).toBe(true);

    const loftRegistry = await repo.getSourceRegistry(LOFT_31);
    expect(loftRegistry.map(entry => entry.id)).toEqual([
      'fixture-history-resolutions-lindenhof-loft-31-v1',
      'fixture-house-guide-lindenhof-loft-31-v1'
    ]);

    for (const unitId of [LOFT_31, BALCONY_21, STUDIO_11, GARDEN_02]) {
      const docs = await repo.list(unitId);
      const house = docs.find(doc => doc.kind === 'house');
      expect(house).toMatchObject({
        unitId,
        kind: 'house',
        approved: true,
        disclosure: { maySpeak: true, mayDisplay: true }
      });
    }
  });

  it('returns guest-disclosable EN, DE, and FR house guide excerpts for Loft 31 heating F.28, Wi-Fi, address, check-in, and no-pets queries', async () => {
    const repo = await repository();

    // Heating / Vaillant F.28 (EN, DE, FR)
    const heatingEn = (await repo.search('heating boiler F.28 reset', LOFT_31)).find(r => r.id.endsWith('#heating-boiler-vaillant-reset'));
    expect(heatingEn).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(heatingEn?.excerpt).toContain('Vaillant ecoTEC');
    expect(heatingEn?.excerpt).toContain('3 seconds');
    expect(heatingEn?.excerpt).toContain('Never touch gas valves');

    const heatingDe = (await repo.search('Gastherme Heizung Flammensymbol Störung', LOFT_31)).find(r => r.id.endsWith('#heating-boiler-vaillant-reset'));
    expect(heatingDe).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(heatingDe?.excerpt).toContain('Gastherme');
    expect(heatingDe?.excerpt).toContain('Maximal einmal');

    const heatingFr = (await repo.search('chaudière chauffage réinitialisation flamme', LOFT_31)).find(r => r.id.endsWith('#heating-boiler-vaillant-reset'));
    expect(heatingFr).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(heatingFr?.excerpt).toContain('chaudière');

    // Wi-Fi (EN, DE, FR)
    const wifiEn = (await repo.search('wifi password', LOFT_31)).find(r => r.id.endsWith('#wifi-network-and-password'));
    expect(wifiEn).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(wifiEn?.excerpt).toContain('Lindenhof-31');
    expect(wifiEn?.excerpt).toContain('Dachboden-3376');

    const wifiDe = (await repo.search('WLAN Passwort', LOFT_31)).find(r => r.id.endsWith('#wifi-network-and-password'));
    expect(wifiDe?.excerpt).toContain('Passwort: Dachboden-3376');

    const wifiFr = (await repo.search('mot de passe routeur mezzanine', LOFT_31)).find(r => r.id.endsWith('#wifi-network-and-password'));
    expect(wifiFr?.excerpt).toContain('Mot de passe : Dachboden-3376');

    // Address (EN, DE, FR)
    const addressEn = (await repo.search('apartment address floor lift', LOFT_31)).find(r => r.id.endsWith('#welcome-and-apartment-identity'));
    expect(addressEn).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(addressEn?.excerpt).toContain('Lindenhofer Straße 38, 10437 Berlin');

    const addressDe = (await repo.search('Dachgeschosswohnung Aufzug Adresse', LOFT_31)).find(r => r.id.endsWith('#welcome-and-apartment-identity'));
    expect(addressDe?.excerpt).toContain('ohne Aufzug');

    const addressFr = (await repo.search('étage ascenseur bâtiment arrière', LOFT_31)).find(r => r.id.endsWith('#welcome-and-apartment-identity'));
    expect(addressFr?.excerpt).toContain('sans ascenseur');

    // Check-in (EN, DE, FR)
    const checkinEn = (await repo.search('check-in courtyard gate keypad', LOFT_31)).find(r => r.id.endsWith('#check-in-gate-and-smart-lock'));
    expect(checkinEn).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(checkinEn?.excerpt).toContain('15:00');

    const checkinDe = (await repo.search('Hoftor Tastenfeld Schlüsselsymbol', LOFT_31)).find(r => r.id.endsWith('#check-in-gate-and-smart-lock'));
    expect(checkinDe?.excerpt).toContain('Hoftor');

    const checkinFr = (await repo.search('portail boulangerie arrivée autonome', LOFT_31)).find(r => r.id.endsWith('#check-in-gate-and-smart-lock'));
    expect(checkinFr?.excerpt).toContain('Portail');

    // No-pets rule (EN, DE, FR)
    const petsEn = (await repo.search('Are pets or dogs allowed?', LOFT_31)).find(r => r.id.endsWith('#pets-and-quiet-hours-house-rules'));
    expect(petsEn).toMatchObject({ unitId: LOFT_31, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(petsEn?.excerpt).toContain('not allowed');

    const petsDe = (await repo.search('Sind Haustiere oder Hunde erlaubt?', LOFT_31)).find(r => r.id.endsWith('#pets-and-quiet-hours-house-rules'));
    expect(petsDe?.excerpt).toContain('nicht erlaubt');

    const petsFr = (await repo.search('animaux chien interdit règlement', LOFT_31)).find(r => r.id.endsWith('#pets-and-quiet-hours-house-rules'));
    expect(petsFr?.excerpt).toContain('strictement interdits');

    // Unit isolation check: every Loft 31 search result stays strictly within Loft 31
    expect((await repo.search('wifi heating keybox', LOFT_31)).every(r => r.unitId === LOFT_31)).toBe(true);
  });

  it('returns the authoritative backup keybox code 2580 (never stale 1937) for Studio 11 and distinct data for Balcony 21 and Garden Flat 02', async () => {
    const repo = await repository();

    const studioKeybox = (await repo.search('backup keybox code bike room keypad blinks red', STUDIO_11))
      .find(r => r.id.endsWith('#backup-key-box-access'));
    expect(studioKeybox).toMatchObject({
      unitId: STUDIO_11,
      kind: 'house',
      maySpeak: true,
      mayDisplay: true
    });
    expect(studioKeybox?.excerpt).toContain('2580');
    expect(studioKeybox?.excerpt).not.toContain('1937');

    const studioKeyboxDe = (await repo.search('Ersatz-Schlüsselbox Fahrradraum rot blinkt', STUDIO_11))
      .find(r => r.id.endsWith('#backup-key-box-access'));
    expect(studioKeyboxDe?.excerpt).toContain('2580');
    expect(studioKeyboxDe?.excerpt).not.toContain('1937');

    // Confirm 1937 never appears anywhere in Studio 11 documents
    const studioDocs = await repo.list(STUDIO_11);
    expect(JSON.stringify(studioDocs)).not.toContain('1937');

    // Balcony 21 central heating + Wi-Fi
    const balconyHeat = (await repo.search('cold shower central heating front building', BALCONY_21))
      .find(r => r.id.endsWith('#heating-and-hot-water-central-system'));
    expect(balconyHeat).toMatchObject({ unitId: BALCONY_21, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(balconyHeat?.excerpt).toContain('central heating');

    const balconyWifi = (await repo.search('wifi password', BALCONY_21))
      .find(r => r.id.endsWith('#wifi-network-and-password'));
    expect(balconyWifi?.excerpt).toContain('Lindenhof-21');
    expect(balconyWifi?.excerpt).toContain('Hofbalkon-8841');

    // Garden Flat 02 dehumidifier + Wi-Fi
    const gardenDehumidifier = (await repo.search('bathroom ventilation dehumidifier mould', GARDEN_02))
      .find(r => r.id.endsWith('#bathroom-ventilation-and-dehumidifier'));
    expect(gardenDehumidifier).toMatchObject({ unitId: GARDEN_02, kind: 'house', maySpeak: true, mayDisplay: true });
    expect(gardenDehumidifier?.excerpt).toContain('Comedes DT 250');

    const gardenWifi = (await repo.search('wifi password', GARDEN_02))
      .find(r => r.id.endsWith('#wifi-network-and-password'));
    expect(gardenWifi?.excerpt).toContain('Lindenhof-02');
    expect(gardenWifi?.excerpt).toContain('Gartenhof-5520');
  });

  it('keeps Loft 31 history precedent staff-private (maySpeak: false, mayDisplay: false) and never leaks it via buildLocalGuidance', async () => {
    const repo = await repository();

    const historyEntry = (await repo.getSourceRegistry(LOFT_31)).find(entry => entry.kind === 'history');
    expect(historyEntry).toMatchObject({
      id: 'fixture-history-resolutions-lindenhof-loft-31-v1',
      unitId: LOFT_31,
      kind: 'history',
      approved: true,
      synthetic: true,
      origin: 'fixture',
      status: 'active',
      disclosure: {
        classification: 'staff-private-precedent',
        maySpeak: false,
        mayDisplay: false,
        staffPrivate: true
      },
      historySemantics: {
        precedentOnly: true,
        notDiagnosis: true,
        noGuestIdentity: true,
        repairNotApprovedByPrecedent: true
      }
    });

    // Curated history cannot be disclosed through approval.
    await expect(
      repo.approve('fixture-history-resolutions-lindenhof-loft-31-v1', LOFT_31, { maySpeak: true, mayDisplay: true })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    // Recurring F.28 lockout precedent stays strictly staff-private.
    const lockoutResults = await repo.search('ignition electrode lockout replacement review', LOFT_31);
    const lockoutHistory = lockoutResults.find(result => result.id.endsWith('#vaillant-f28-recurring-lockout-precedent'));
    expect(lockoutHistory).toMatchObject({
      unitId: LOFT_31,
      kind: 'history',
      maySpeak: false,
      mayDisplay: false
    });

    const lockoutOnlyGuidance = guidanceFor(
      LOFT_31,
      'The heating went out again in the bedroom.',
      lockoutResults.filter(result => result.kind === 'history')
    );
    expect(lockoutOnlyGuidance.action).not.toBe('answer');
    expect(lockoutOnlyGuidance.screenCard).toBeUndefined();
    expect(lockoutOnlyGuidance.text).not.toContain('ignition electrode');
    expect(lockoutOnlyGuidance.text).not.toContain('replacement review');

    // Recurring damp/mould precedent stays strictly staff-private.
    const dampResults = await repo.search('recurring damp mould inspection hinterhaus', LOFT_31);
    const dampHistory = dampResults.find(result => result.id.endsWith('#back-building-recurring-damp-mould-precedent'));
    expect(dampHistory).toMatchObject({
      unitId: LOFT_31,
      kind: 'history',
      maySpeak: false,
      mayDisplay: false
    });

    const dampOnlyGuidance = guidanceFor(
      LOFT_31,
      'Is there damp or mould in the bathroom?',
      dampResults.filter(result => result.kind === 'history')
    );
    expect(dampOnlyGuidance.action).not.toBe('answer');
    expect(dampOnlyGuidance.screenCard).toBeUndefined();
    expect(dampOnlyGuidance.text).not.toContain('anti-mould treatment');
    expect(dampOnlyGuidance.text).not.toContain('occupancy-safety review');
  });
});
