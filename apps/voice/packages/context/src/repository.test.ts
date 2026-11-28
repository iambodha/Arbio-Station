import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DocumentDisclosure, SessionSnapshot, SourceReference } from '@arbio-station/voice-contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildLocalGuidance,
  createContextRepository,
  MAX_PDF_BYTES,
  MAX_STORE_SERIALIZED_BYTES,
  type ArbioStationContextRepository
} from './index.js';
import { createSyntheticPdf } from './test-support/pdf-fixture.js';

const UNIT = 'demo-unit-01';
const KASTANIENHOF_UNIT = 'kastanienhof-3b';

function emptySession(): SessionSnapshot {
  return {
    id: 'session-context-test',
    unitId: UNIT,
    createdAt: '2026-11-27T10:00:00.000Z',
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

function guidanceFor(text: string, sources: SourceReference[]) {
  return buildLocalGuidance({
    session: emptySession(),
    role: 'guest',
    text,
    sources
  });
}

describe('context repository', () => {
  let dataDir: string;
  let repositories: ArbioStationContextRepository[];

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'arbio-station-context-test-'));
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

  it('returns approved synthetic sources with unit scope, page references, multilingual text and disclosure flags', async () => {
    const repo = await repository();

    const blanketResults = await repo.search('Where are the spare blankets?', UNIT);
    expect(blanketResults.length).toBeGreaterThan(0);
    const blanket = blanketResults[0];
    expect(blanket?.id).toContain('fixture-house-guide-demo-unit-01-v1#spare-blankets');
    expect(blanket?.page).toBe(4);
    expect(blanket?.unitId).toBe(UNIT);
    expect(blanket?.maySpeak).toBe(true);
    expect(blanket?.mayDisplay).toBe(true);
    expect(blanket?.excerpt).toContain('top shelf');

    await expect(repo.search('Where are the spare blankets?', 'other-unit')).resolves.toEqual([]);

    const germanResults = await repo.search('Wo sind die Ersatzdecken?', UNIT);
    expect(germanResults.some(result => result.id.includes('spare-blankets'))).toBe(true);
    expect(germanResults.find(result => result.id.includes('spare-blankets'))?.excerpt).toContain('obersten Fach');

    const wifi = (await repo.search('wifi password', UNIT)).find(result => result.id.includes('wifi-demo-credentials'));
    expect(wifi).toBeDefined();
    expect(wifi?.maySpeak).toBe(false);
    expect(wifi?.mayDisplay).toBe(false);
    const wifiGuidance = guidanceFor('What is the wifi password?', await repo.search('wifi password', UNIT));
    expect(wifiGuidance.action).toBe('wait');
    expect(wifiGuidance.screenCard).toBeUndefined();
    expect(wifiGuidance.text).not.toContain('demo-only-not-a-real-password');

    const history = (await repo.search('bedroom radiator control cold', UNIT)).find(result => result.kind === 'history');
    expect(history).toBeDefined();
    expect(history?.maySpeak).toBe(false);
    expect(history?.mayDisplay).toBe(false);
    expect(history?.id).toContain('bedroom-heating-precedent');

    const registry = await repo.getSourceRegistry(UNIT);
    const historyEntry = registry.find(entry => entry.kind === 'history');
    expect(historyEntry?.historySemantics).toEqual({
      precedentOnly: true,
      notDiagnosis: true,
      noGuestIdentity: true,
      repairNotApprovedByPrecedent: true
    });
    expect(historyEntry?.reviewDate).toBe('2026-11-27');
  });

  it('loads the synthetic Kastanienhof 3B fixtures as an approved separate unit while preserving the demo unit', async () => {
    const repo = await repository();

    const registry = await repo.getSourceRegistry(KASTANIENHOF_UNIT);
    const houseEntry = registry.find(entry => entry.id === 'fixture-house-guide-kastanienhof-3b-v1');
    expect(houseEntry).toMatchObject({
      unitId: KASTANIENHOF_UNIT,
      kind: 'house',
      approved: true,
      synthetic: true,
      origin: 'fixture',
      status: 'active',
      sectionCount: 50
    });
    expect(houseEntry?.disclosure).toMatchObject({ maySpeak: true, mayDisplay: true, staffPrivate: false });

    const historyEntry = registry.find(entry => entry.id === 'fixture-history-resolutions-kastanienhof-3b-v1');
    expect(historyEntry).toMatchObject({
      unitId: KASTANIENHOF_UNIT,
      kind: 'history',
      approved: true,
      synthetic: true,
      origin: 'fixture',
      status: 'active',
      sectionCount: 8
    });
    expect(historyEntry?.disclosure).toMatchObject({ maySpeak: false, mayDisplay: false, staffPrivate: true });
    expect(historyEntry?.historySemantics).toEqual({
      precedentOnly: true,
      notDiagnosis: true,
      noGuestIdentity: true,
      repairNotApprovedByPrecedent: true
    });

    const towels = await repo.search('Where are the spare towels?', KASTANIENHOF_UNIT);
    expect(towels.some(result => result.id.endsWith('#towels-location') && result.maySpeak && result.mayDisplay)).toBe(true);

    const wifi = (await repo.search('wifi password', KASTANIENHOF_UNIT)).find(result => result.id.endsWith('#wifi-network-and-password'));
    expect(wifi).toMatchObject({ unitId: KASTANIENHOF_UNIT, maySpeak: true, mayDisplay: true });
    expect(wifi?.excerpt).toContain('Kastanienhof_3B');

    expect((await repo.search('heating cold boiler pressure', KASTANIENHOF_UNIT)).some(result => result.id.endsWith('#heating-cold-troubleshooting'))).toBe(true);
    expect((await repo.search('induction hob locked', KASTANIENHOF_UNIT)).some(result => result.id.endsWith('#induction-hob-child-lock'))).toBe(true);
    expect((await repo.search('pharmacy open Sunday', KASTANIENHOF_UNIT)).some(result => result.id.endsWith('#pharmacy-and-sunday-duty'))).toBe(true);

    const germanBlankets = await repo.search('Wo sind die Ersatzdecken?', KASTANIENHOF_UNIT);
    const germanBedroom = germanBlankets.find(result => result.id.endsWith('#bedroom-wardrobe-and-spare-blankets'));
    expect(germanBedroom?.excerpt).toContain('obersten Fach');

    const history = (await repo.search('boiler pressure low heating', KASTANIENHOF_UNIT)).find(result => result.id.endsWith('#boiler-pressure-low-precedent'));
    expect(history).toMatchObject({ kind: 'history', maySpeak: false, mayDisplay: false, unitId: KASTANIENHOF_UNIT });

    const demoBlankets = await repo.search('spare blankets', UNIT);
    expect(demoBlankets.some(result => result.id.includes('fixture-house-guide-demo-unit-01-v1#spare-blankets'))).toBe(true);
    expect(demoBlankets.some(result => result.unitId === KASTANIENHOF_UNIT)).toBe(false);
  });

  it('keeps approved uploads private without disclosure, then explicit disclosure enables source-backed guidance and cards', async () => {
    const repo = await repository();
    const bytes = createSyntheticPdf([['The fuse box is behind the hallway mirror.']]);

    const ingested = await repo.ingestPdf(bytes, { title: 'Synthetic uploaded guide', unitId: UNIT });
    expect(ingested.approved).toBe(false);
    expect(ingested.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
    expect(ingested.version).toMatch(/^pdf-sha256-[a-f0-9]{16}$/u);
    expect(ingested.pages).toEqual([{ page: 1, text: expect.stringContaining('fuse box') }]);
    expect(await repo.search('Where is the fuse box?', UNIT)).toEqual([]);

    const pendingReport = await repo.getIngestionReport(ingested.id, UNIT);
    expect(pendingReport?.reviewState).toBe('pending-operator-review');
    expect(pendingReport?.contentHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(pendingReport?.textPages).toEqual([1]);
    expect(pendingReport?.unpublishedPages).toEqual([1]);

    const approvedPrivate = await repo.approve(ingested.id, UNIT);
    expect(approvedPrivate.approved).toBe(true);
    expect(approvedPrivate.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
    const privateResults = await repo.search('Where is the fuse box?', UNIT);
    const privateUpload = privateResults.find(result => result.id.startsWith(`${ingested.id}#`));
    expect(privateUpload).toMatchObject({ page: 1, unitId: UNIT, maySpeak: false, mayDisplay: false });
    const privateGuidance = guidanceFor('Where is the fuse box?', privateResults);
    expect(privateGuidance.action).toBe('wait');
    expect(privateGuidance.text).not.toContain('hallway mirror');
    expect(privateGuidance.screenCard).toBeUndefined();
    await expect(repo.search('Where is the fuse box?', 'other-unit')).resolves.toEqual([]);

    const approvedDisclosed = await repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true });
    expect(approvedDisclosed.approved).toBe(true);
    expect(approvedDisclosed.disclosure).toEqual({ maySpeak: true, mayDisplay: true });
    expect((await repo.list(UNIT)).find(document => document.id === ingested.id)?.disclosure).toEqual({ maySpeak: true, mayDisplay: true });
    const registryEntry = (await repo.getSourceRegistry(UNIT)).find(entry => entry.id === ingested.id);
    expect(registryEntry?.disclosure).toMatchObject({
      classification: 'general-guest-guidance',
      maySpeak: true,
      mayDisplay: true,
      staffPrivate: false
    });

    const disclosedResults = await repo.search('Where is the fuse box?', UNIT);
    const disclosedUpload = disclosedResults.find(result => result.id.startsWith(`${ingested.id}#`));
    expect(disclosedUpload).toMatchObject({ page: 1, unitId: UNIT, maySpeak: true, mayDisplay: true });
    const disclosedGuidance = guidanceFor('Where is the fuse box?', disclosedResults);
    expect(disclosedGuidance.action).toBe('answer');
    expect(disclosedGuidance.sourceIds).toContain(disclosedUpload?.id);
    expect(disclosedGuidance.text).toContain('hallway mirror');
    expect(disclosedGuidance.screenCard?.sourceIds).toEqual([disclosedUpload?.id]);
    expect(disclosedGuidance.screenCard?.body).toContain('hallway mirror');

    const approvedReport = await repo.getIngestionReport(ingested.id, UNIT);
    expect(approvedReport?.reviewState).toBe('operator-approved');
    expect(approvedReport?.approvedAt).toBeDefined();
    await expect(repo.approve(ingested.id, UNIT)).resolves.toMatchObject({ id: ingested.id, approved: true });
  });

  it('persists an explicit later decision that returns approved house material to private', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(createSyntheticPdf([['The reversible disclosure phrase is synthetic.']]), { title: 'Reversible disclosure PDF', unitId: UNIT });
    await repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true });
    expect((await repo.search('reversible disclosure phrase', UNIT)).find(result => result.id.startsWith(`${ingested.id}#`))).toMatchObject({ maySpeak: true, mayDisplay: true });

    const reprivatized = await repo.approve(ingested.id, UNIT, { maySpeak: false, mayDisplay: false });
    expect(reprivatized.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
    const results = await repo.search('reversible disclosure phrase', UNIT);
    expect(results.find(result => result.id.startsWith(`${ingested.id}#`))).toMatchObject({ maySpeak: false, mayDisplay: false });
    const guidance = guidanceFor('reversible disclosure phrase', results);
    expect(guidance.action).toBe('wait');
    expect(guidance.text).not.toContain('synthetic');
    expect(guidance.screenCard).toBeUndefined();
  });

  it('recomputes disclosure classification across chained approval patch decisions', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(createSyntheticPdf([['The chained disclosure classification phrase is synthetic.']]), { title: 'Chained disclosure PDF', unitId: UNIT });
    const registryDisclosure = async () => (await repo.getSourceRegistry(UNIT)).find(entry => entry.id === ingested.id)?.disclosure;

    await repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true });
    expect(await registryDisclosure()).toMatchObject({ classification: 'general-guest-guidance', maySpeak: true, mayDisplay: true, staffPrivate: false });

    await repo.approve(ingested.id, UNIT, { maySpeak: false, mayDisplay: true });
    expect(await registryDisclosure()).toMatchObject({ classification: 'display-only', maySpeak: false, mayDisplay: true, staffPrivate: false });

    await repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: false });
    expect(await registryDisclosure()).toMatchObject({ classification: 'general-guest-guidance', maySpeak: true, mayDisplay: false, staffPrivate: false });

    await repo.approve(ingested.id, UNIT, { maySpeak: false, mayDisplay: false });
    expect(await registryDisclosure()).toMatchObject({ classification: 'staff-private', maySpeak: false, mayDisplay: false, staffPrivate: true });
  });

  it('rejects a differing disclosure patch for an immutable approved house fixture instead of silently ignoring it', async () => {
    const repo = await repository();
    const houseDocument = (await repo.list(UNIT)).find(document => document.kind === 'house' && document.id.startsWith('fixture-'));
    expect(houseDocument).toBeDefined();
    expect(houseDocument?.disclosure).toEqual({ maySpeak: true, mayDisplay: true });

    await expect(repo.approve(houseDocument?.id ?? 'missing', UNIT, { maySpeak: false, mayDisplay: false }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(repo.approve(houseDocument?.id ?? 'missing', UNIT, { maySpeak: true, mayDisplay: true }))
      .resolves.toMatchObject({ id: houseDocument?.id, approved: true, disclosure: { maySpeak: true, mayDisplay: true } });

    const blanket = (await repo.search('spare blankets', UNIT)).find(result => result.id.includes('spare-blankets'));
    expect(blanket).toMatchObject({ maySpeak: true, mayDisplay: true });
  });

  it('persists approved PDF disclosure decisions across repository instances inside the injected dataDir', async () => {
    const first = await repository();
    const ingested = await first.ingestPdf(createSyntheticPdf([['The synthetic storage key phrase is persistent.']]), { title: 'Persistence fixture PDF', unitId: UNIT });
    await first.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: false });
    await first.close();

    const second = await repository();
    const results = await second.search('persistent storage key phrase', UNIT);
    const persisted = results.find(result => result.id.startsWith(`${ingested.id}#`));
    expect(persisted).toMatchObject({ maySpeak: true, mayDisplay: false, unitId: UNIT, page: 1 });
    expect((await second.list(UNIT)).find(document => document.id === ingested.id)?.disclosure).toEqual({ maySpeak: true, mayDisplay: false });
    const registry = await second.getSourceRegistry(UNIT);
    expect(registry.some(entry => entry.id === ingested.id && entry.origin === 'pdf' && entry.approved && entry.disclosure.maySpeak && !entry.disclosure.mayDisplay)).toBe(true);
    const guidance = guidanceFor('persistent storage key phrase', results);
    expect(guidance.action).toBe('answer');
    expect(guidance.screenCard).toBeUndefined();
  });

  it('keeps display-only uploaded facts out of guidance speech while permitting their source card', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(
      createSyntheticPdf([['The display only meter cupboard is behind the hall door.']]),
      { title: 'Display-only synthetic upload', unitId: UNIT }
    );
    await repo.approve(ingested.id, UNIT, { maySpeak: false, mayDisplay: true });

    const results = await repo.search('Where is the meter cupboard?', UNIT);
    const uploaded = results.find(result => result.id.startsWith(`${ingested.id}#`));
    expect(uploaded).toMatchObject({ maySpeak: false, mayDisplay: true, page: 1 });
    const guidance = guidanceFor('Where is the meter cupboard?', results);
    expect(guidance.action).toBe('wait');
    expect(guidance.text).not.toContain('behind the hall door');
    expect(guidance.screenCard?.sourceIds).toEqual([uploaded?.id]);
    expect(guidance.screenCard?.body).toContain('behind the hall door');
    expect(guidance.uncertainties).toContain('source-not-speak-permitted');
  });

  it('rejects malformed or extra approval disclosure fields before mutating approval state', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(createSyntheticPdf([['A safe synthetic disclosure validation phrase.']]), { title: 'Disclosure validation PDF', unitId: UNIT });

    await expect(repo.approve(ingested.id, UNIT, { maySpeak: 'yes', mayDisplay: true } as unknown as DocumentDisclosure))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true, extra: true } as unknown as DocumentDisclosure))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const persisted = (await repo.list(UNIT)).find(document => document.id === ingested.id);
    expect(persisted?.approved).toBe(false);
    expect(persisted?.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
  });

  it('keeps curated private history private even if disclosure is requested through approval', async () => {
    const repo = await repository();
    const historyDocument = (await repo.list(UNIT)).find(document => document.kind === 'history');
    expect(historyDocument).toBeDefined();
    expect(historyDocument?.disclosure).toEqual({ maySpeak: false, mayDisplay: false });

    await expect(repo.approve(historyDocument?.id ?? 'missing', UNIT, { maySpeak: true, mayDisplay: true }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const historySources = await repo.search('shower water temperature pressure flow', UNIT);
    const historySource = historySources.find(result => result.kind === 'history');
    expect(historySource).toMatchObject({ maySpeak: false, mayDisplay: false, unitId: UNIT });
    const guidance = guidanceFor('The shower water temperature is wrong.', historySources);
    expect(guidance.action).not.toBe('answer');
    expect(guidance.screenCard).toBeUndefined();
    expect(guidance.text).not.toContain('once turned out');
    expect(guidance.text).not.toContain('plumbing work');

    const registryEntry = (await repo.getSourceRegistry(UNIT)).find(entry => entry.id === historyDocument?.id);
    expect(registryEntry?.disclosure).toMatchObject({ maySpeak: false, mayDisplay: false, staffPrivate: true });
  });

  it('rejects malformed, non-PDF and oversize inputs without indexing them', async () => {
    const repo = await repository();
    await expect(repo.ingestPdf(new Uint8Array([1, 2, 3, 4]), { title: 'bad', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_MALFORMED' });
    await expect(repo.ingestPdf(new TextEncoder().encode('not a pdf'), { title: 'bad', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_MALFORMED' });
    await expect(repo.ingestPdf(new TextEncoder().encode('%PDF-1.4\nbroken malformed fixture'), { title: 'broken pdf', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_MALFORMED' });
    await expect(repo.ingestPdf(createSyntheticPdf([]), { title: 'zero page pdf', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_MALFORMED' });
    await expect(repo.ingestPdf(new Uint8Array(MAX_PDF_BYTES + 1), { title: 'too big', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_TOO_LARGE' });
    await expect(repo.ingestPdf(
      createSyntheticPdf([['This must not become public through an upload-time side channel.']]),
      { title: 'upload side channel', unitId: UNIT, disclosure: { maySpeak: true, mayDisplay: true } } as unknown as { title: string; unitId: string }
    )).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await repo.list(UNIT)).filter(document => document.title === 'bad' || document.title === 'broken pdf' || document.title === 'zero page pdf' || document.title === 'too big' || document.title === 'upload side channel')).toEqual([]);
  });

  it('marks empty/scanned pages as OCR-required and blocks approval when no text page exists', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(createSyntheticPdf([[]]), { title: 'Synthetic scanned PDF', unitId: UNIT });
    expect(ingested.pages).toEqual([{ page: 1, text: '' }]);

    const report = await repo.getIngestionReport(ingested.id, UNIT);
    expect(report?.ocrRequiredPages).toEqual([1]);
    expect(report?.warnings.join(' ')).toContain('ocr-required');

    await expect(repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true })).rejects.toMatchObject({ code: 'OCR_REQUIRED' });
    const blocked = await repo.getIngestionReport(ingested.id, UNIT);
    expect(blocked?.reviewState).toBe('blocked-ocr-required');
    const blockedDocument = (await repo.list(UNIT)).find(document => document.id === ingested.id);
    expect(blockedDocument?.approved).toBe(false);
    expect(blockedDocument?.disclosure).toEqual({ maySpeak: false, mayDisplay: false });
  });

  it('approves only extractable pages in a mixed PDF and keeps OCR-required pages visibly unpublished', async () => {
    const repo = await repository();
    const ingested = await repo.ingestPdf(
      createSyntheticPdf([['The laundry room instructions are on this synthetic page.'], []]),
      { title: 'Mixed synthetic PDF', unitId: UNIT }
    );
    await repo.approve(ingested.id, UNIT, { maySpeak: true, mayDisplay: true });
    const report = await repo.getIngestionReport(ingested.id, UNIT);
    expect(report?.textPages).toEqual([1]);
    expect(report?.ocrRequiredPages).toEqual([2]);
    expect(report?.unpublishedPages).toEqual([2]);

    const registryEntry = (await repo.getSourceRegistry(UNIT)).find(entry => entry.id === ingested.id);
    expect(registryEntry?.status).toBe('incomplete-extraction');
    const results = await repo.search('laundry room instructions', UNIT);
    expect(results.some(result => result.page === 1 && result.maySpeak && result.mayDisplay)).toBe(true);
    expect(results.some(result => result.page === 2)).toBe(false);
    expect(results.every(result => result.id.startsWith(`${ingested.id}#`) ? result.page === 1 : true)).toBe(true);
  });

  it('rejects PDFs over one hundred pages', async () => {
    const repo = await repository();
    const pages = Array.from({ length: 101 }, (_, index) => [`Synthetic page ${index + 1} has enough text.`] as const);
    await expect(repo.ingestPdf(createSyntheticPdf(pages), { title: 'too many pages', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_TOO_MANY_PAGES' });
  });

  it('rejects extracted text expansion beyond the bounded indexing size', async () => {
    const repo = await repository();
    const pages = Array.from({ length: 51 }, () => Array.from({ length: 20 }, () => `${'x'.repeat(1_000)} bounded expansion fixture`));
    await expect(repo.ingestPdf(createSyntheticPdf(pages, 1), { title: 'text expansion pdf', unitId: UNIT }))
      .rejects.toMatchObject({ code: 'PDF_TEXT_TOO_LARGE' });
    expect((await repo.list(UNIT)).some(document => document.title === 'text expansion pdf')).toBe(false);
  });

  it('rejects traversal-like unit and document identifiers rather than treating them as paths', async () => {
    const repo = await repository();
    for (const badUnit of ['../outside', '..', 'a/b', 'a\\b', '.hidden']) {
      await expect(repo.search('blankets', badUnit)).rejects.toMatchObject({ code: 'INVALID_UNIT_ID' });
      await expect(repo.list(badUnit)).rejects.toMatchObject({ code: 'INVALID_UNIT_ID' });
      await expect(repo.ingestPdf(createSyntheticPdf([['safe synthetic text']]), { title: 'bad unit', unitId: badUnit }))
        .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await expect(repo.approve('../escape', UNIT)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(repo.search('blankets\u0000', UNIT)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses an oversized persistent index before reading or overwriting it', async () => {
    const file = await open(path.join(dataDir, 'repository-index.json'), 'w');
    try {
      await file.truncate(MAX_STORE_SERIALIZED_BYTES + 1);
    } finally {
      await file.close();
    }

    await expect(createContextRepository({ dataDir })).rejects.toMatchObject({ code: 'STORE_LIMIT_EXCEEDED' });
  });

  it('refuses a persistent index beyond the bounded record count', async () => {
    await writeFile(
      path.join(dataDir, 'repository-index.json'),
      JSON.stringify({ schemaVersion: 1, records: Array.from({ length: 101 }, () => ({})) }),
      'utf8'
    );

    await expect(createContextRepository({ dataDir })).rejects.toMatchObject({ code: 'STORE_LIMIT_EXCEEDED' });
  });

  it('fails closed on a corrupt persistent index instead of overwriting it', async () => {
    const first = await repository();
    await first.close();
    await writeFile(path.join(dataDir, 'repository-index.json'), '{not-json', 'utf8');
    await expect(createContextRepository({ dataDir })).rejects.toMatchObject({ code: 'STORE_CORRUPT' });
  });
});
