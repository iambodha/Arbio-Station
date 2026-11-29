import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContextRepository, DocumentDisclosure, KnowledgeDocument, SourceReference } from '@arbio-station/voice-contracts';
import { z } from 'zod';
import { getQontextIntegrationStatus, type QontextIntegrationStatus } from './adapters/qontext.js';
import { ContextRepositoryError } from './errors.js';
import {
  documentDisclosureSchema,
  fixtureFileSchema,
  ingestPdfInputSchema,
  knowledgeDocumentSchema,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_RESULTS,
  MAX_STORE_RECORDS,
  MAX_STORE_SERIALIZED_BYTES,
  repositoryStoreSchema,
  safeIdSchema,
  sourceRegistryEntrySchema,
  storedDocumentRecordSchema,
  unitIdSchema,
  type Disclosure,
  type FixtureDocument,
  type PdfIngestionReport,
  type SourceRegistryEntry,
  type SourceSection,
  type StoredDocumentRecord
} from './model.js';
import { extractPdfText } from './pdf-extract.js';
import { boundedExcerpt, collapseWhitespace, normalizeForSearch, sha256Hex, tokenize, uniqueStrings } from './text-utils.js';
import { resolveCanonicalUnitId } from './units.js';

export interface ContextRepositoryOptions {
  dataDir?: string;
  qontextApiKey?: string;
  qontextApiUrl?: string;
}

export interface ContextAdapterStatuses {
  qontext: QontextIntegrationStatus;
}

export interface ArbioStationContextRepository extends ContextRepository {
  getSourceRegistry(unitId?: string): Promise<SourceRegistryEntry[]>;
  getIngestionReport(documentId: string, unitId: string): Promise<PdfIngestionReport | undefined>;
  getAdapterStatuses(): ContextAdapterStatuses;
  close(): Promise<void>;
}

type RuntimeRecord = Omit<StoredDocumentRecord, 'ingestionReport'> & {
  ingestionReport?: PdfIngestionReport;
};

const ingestRuntimeSchema = ingestPdfInputSchema;

type IngestRuntimeInput = z.infer<typeof ingestRuntimeSchema>;

const PRIVATE_DISCLOSURE_FLAGS: DocumentDisclosure = Object.freeze({
  maySpeak: false,
  mayDisplay: false
});

const DEFAULT_INGEST_DISCLOSURE: Disclosure = Object.freeze({
  classification: 'staff-private',
  maySpeak: false,
  mayDisplay: false,
  staffPrivate: true
});

function documentDisclosureFlags(disclosure: Disclosure): DocumentDisclosure {
  return { maySpeak: disclosure.maySpeak, mayDisplay: disclosure.mayDisplay };
}

function parseApprovalDisclosure(input: DocumentDisclosure | undefined): DocumentDisclosure | undefined {
  if (input === undefined) return undefined;
  const parsed = documentDisclosureSchema.safeParse(input);
  if (!parsed.success) {
    throw new ContextRepositoryError('INVALID_INPUT', 'Approval disclosure must contain boolean maySpeak and mayDisplay flags only.');
  }
  return parsed.data;
}

function sameDisclosureFlags(a: DocumentDisclosure, b: DocumentDisclosure): boolean {
  return a.maySpeak === b.maySpeak && a.mayDisplay === b.mayDisplay;
}

/**
 * Approval and disclosure are related but distinct review decisions. Uploads
 * are always ingested staff-private. Omitting the optional approval flags keeps
 * that private default; only explicit trusted operator flags can permit guest
 * speech or display. Historical precedent is never guest-disclosable through
 * this narrow document-level contract.
 */
function approvedDisclosure(kind: KnowledgeDocument['kind'], base: Disclosure, patch: DocumentDisclosure | undefined): Disclosure {
  if (kind === 'history') {
    if (patch?.maySpeak === true || patch?.mayDisplay === true) {
      throw new ContextRepositoryError('INVALID_INPUT', 'Historical precedent remains staff-private and cannot be approved for guest speech/display.');
    }
    return {
      ...base,
      classification: 'staff-private-precedent',
      maySpeak: false,
      mayDisplay: false,
      staffPrivate: true
    };
  }

  const flags = patch ?? PRIVATE_DISCLOSURE_FLAGS;
  if (!flags.maySpeak && !flags.mayDisplay) {
    return {
      classification: 'staff-private',
      maySpeak: false,
      mayDisplay: false,
      staffPrivate: true
    };
  }
  return {
    classification: flags.maySpeak ? 'general-guest-guidance' : 'display-only',
    maySpeak: flags.maySpeak,
    mayDisplay: flags.mayDisplay,
    staffPrivate: false
  };
}

function withDocumentDisclosure(record: RuntimeRecord, disclosure: Disclosure): RuntimeRecord {
  return {
    ...record,
    document: {
      ...record.document,
      disclosure: documentDisclosureFlags(disclosure)
    },
    sections: record.sections.map(section => ({
      ...section,
      disclosure
    })),
    registryEntry: {
      ...record.registryEntry,
      disclosure
    }
  };
}

const HOUSE_BEFORE_HISTORY: Record<SourceReference['kind'], number> = {
  house: 0,
  history: 1,
  web: 2
};

const SEARCH_STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'where', 'when', 'what', 'which', 'why', 'how', 'can', 'could', 'do', 'does', 'did', 'i', 'you', 'we', 'it', 'this', 'that', 'there', 'in', 'on', 'at', 'to', 'for', 'of', 'and', 'or', 'my', 'me', 'please',
  'der', 'die', 'das', 'ist', 'sind', 'wo', 'was', 'wie', 'wann', 'ich', 'du', 'wir', 'es', 'nicht', 'kein', 'keine', 'und', 'oder', 'bitte', 'im', 'in', 'am', 'ein', 'eine',
  'le', 'la', 'les', 'est', 'sont', 'ou', 'où', 'quoi', 'comment', 'quand', 'je', 'tu', 'nous', 'il', 'elle', 'ne', 'pas', 'et', 'dans', 'un', 'une', 'des',
  'il', 'lo', 'gli', 'che', 'chi', 'dove', 'come', 'quando', 'perché', 'perche', 'sono', 'siamo', 'non', 'con', 'nel', 'nella', 'del', 'della', 'per', 'una', 'uno'
]);

function meaningfulSearchTokens(tokens: readonly string[]): string[] {
  return tokens.filter(token => token.length > 2 && !SEARCH_STOP_WORDS.has(token));
}

function firstLocalized(value: { en?: string; de?: string; fr?: string; it?: string }): string {
  return value.en ?? value.de ?? value.fr ?? value.it ?? '';
}

function localizedValues(value: { en?: string; de?: string; fr?: string; it?: string } | undefined): string[] {
  if (value === undefined) return [];
  return uniqueStrings([value.en, value.de, value.fr, value.it].filter((item): item is string => typeof item === 'string'));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isNodeNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT';
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

function assertSafeStorePath(rootDir: string, fileName: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(fileName)) {
    throw new ContextRepositoryError('PATH_ESCAPE', 'Internal store file name failed validation.');
  }
  const candidate = path.resolve(rootDir, fileName);
  const relative = path.relative(rootDir, candidate);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ContextRepositoryError('PATH_ESCAPE', 'Refusing to access a path outside the repository data directory.');
  }
  return candidate;
}

function sourceReferenceId(documentId: string, sectionId: string): string {
  return `${documentId}#${sectionId}`;
}

function fixtureDocumentToRecord(fixture: FixtureDocument): RuntimeRecord {
  const pageTexts = new Map<number, string[]>();
  const sections: SourceSection[] = fixture.sections.map(section => {
    const canonicalText = firstLocalized(section.text);
    const disclosure = section.disclosure ?? fixture.disclosure;
    if (!pageTexts.has(section.page)) pageTexts.set(section.page, []);
    pageTexts.get(section.page)?.push(canonicalText);
    return {
      id: section.id,
      page: section.page,
      heading: firstLocalized(section.heading),
      text: canonicalText,
      localizedText: section.text,
      keywords: section.keywords,
      disclosure,
      publishable: true,
      extraction: 'fixture'
    };
  });

  const pages = [...pageTexts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, texts]) => ({ page, text: texts.join('\n\n') }));
  const document: KnowledgeDocument = {
    id: fixture.id,
    title: fixture.title,
    unitId: fixture.unitId,
    version: fixture.version,
    kind: fixture.kind,
    pages,
    approved: fixture.approved,
    createdAt: fixture.createdAt,
    disclosure: documentDisclosureFlags(fixture.disclosure)
  };
  const registryEntry: SourceRegistryEntry = {
    id: fixture.id,
    title: fixture.title,
    unitId: fixture.unitId,
    version: fixture.version,
    kind: fixture.kind,
    approved: fixture.approved,
    createdAt: fixture.createdAt,
    reviewedAt: fixture.reviewedAt,
    effectiveFrom: fixture.effectiveFrom,
    reviewDate: fixture.reviewDate,
    contentHash: fixture.contentHash,
    synthetic: true,
    origin: 'fixture',
    disclosure: fixture.disclosure,
    historySemantics: fixture.historySemantics,
    pageCount: pages.length,
    sectionCount: sections.length,
    ocrRequiredPages: [],
    unpublishedPages: [],
    status: fixture.approved ? 'active' : 'pending-review'
  };
  return { document, sections, registryEntry };
}

async function resolveFixtureDirectory(): Promise<string> {
  const candidates = [
    fileURLToPath(new URL('../../../fixtures/', import.meta.url)),
    path.resolve(process.cwd(), 'fixtures')
  ];
  for (const candidate of candidates) {
    if (await isDirectory(candidate)) return candidate;
  }
  throw new ContextRepositoryError('FIXTURES_UNAVAILABLE', 'Synthetic fixture directory is unavailable; repository cannot silently substitute real or invented data.');
}

async function loadFixtureRecords(): Promise<RuntimeRecord[]> {
  const fixtureDirectory = await resolveFixtureDirectory();
  const names = (await fs.readdir(fixtureDirectory))
    .filter(name => /^[a-z0-9][a-z0-9.-]*\.fixture\.json$/i.test(name))
    .sort();
  const records: RuntimeRecord[] = [];
  for (const name of names) {
    const filePath = assertSafeStorePath(fixtureDirectory, name);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(await fs.readFile(filePath, 'utf8'));
    } catch {
      throw new ContextRepositoryError('FIXTURE_INVALID', `Synthetic fixture ${name} is not valid JSON.`);
    }
    const parsed = fixtureFileSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new ContextRepositoryError('FIXTURE_INVALID', `Synthetic fixture ${name} failed schema validation.`);
    }
    for (const document of parsed.data.documents) {
      const record = fixtureDocumentToRecord(document);
      knowledgeDocumentSchema.parse(record.document);
      sourceRegistryEntrySchema.parse(record.registryEntry);
      records.push(record);
    }
  }
  return records;
}

function splitPdfPageIntoSections(page: number, text: string, disclosure: Disclosure): SourceSection[] {
  const cleaned = collapseWhitespace(text);
  if (cleaned.length === 0) return [];
  const paragraphs = cleaned.split(/\n\s*\n/u).map(part => part.trim()).filter(part => part.length > 0);
  const parts = paragraphs.length > 0 ? [...paragraphs] : [cleaned];
  if (parts.length > 20) {
    const overflow = parts.splice(19).join('\n\n');
    parts[19] = overflow;
  }
  return parts.map((part, index) => ({
    id: `page-${page}-section-${index + 1}`,
    page,
    text: part,
    keywords: [],
    disclosure,
    publishable: true,
    extraction: 'pdf-text'
  }));
}

function parseIngestInput(input: unknown): IngestRuntimeInput {
  const parsed = ingestRuntimeSchema.safeParse(input);
  if (!parsed.success) {
    throw new ContextRepositoryError('INVALID_INPUT', 'PDF ingest input must contain a bounded title and safe unitId.');
  }
  return parsed.data;
}

function validateUnitId(unitId: string): string {
  const parsed = unitIdSchema.safeParse(unitId);
  if (!parsed.success) {
    throw new ContextRepositoryError('INVALID_UNIT_ID', 'unitId is invalid or unsafe.');
  }
  return parsed.data;
}

function searchableTextVariants(section: SourceSection): string[] {
  return uniqueStrings([section.text, ...localizedValues(section.localizedText)].filter(text => text.length > 0));
}

function scoreSection(section: SourceSection, query: string, queryTokens: readonly string[]): number {
  const normalizedQuery = normalizeForSearch(query);
  const heading = normalizeForSearch(section.heading ?? '');
  const keywords = section.keywords.map(normalizeForSearch);
  const variants = searchableTextVariants(section).map(normalizeForSearch);
  let score = 0;

  for (const token of queryTokens) {
    for (const keyword of keywords) {
      if (keyword === token) score += 8;
      else if (keyword.includes(token) || token.includes(keyword)) score += 3;
    }
    if (heading.length > 0) {
      if (heading.split(' ').includes(token)) score += 5;
      else if (heading.includes(token)) score += 2;
    }
    for (const variant of variants) {
      const words = variant.split(' ');
      if (words.includes(token)) score += 4;
      else if (variant.includes(token)) score += 2;
    }
  }

  if (normalizedQuery.length >= 4) {
    if (heading.includes(normalizedQuery)) score += 8;
    for (const variant of variants) {
      if (variant.includes(normalizedQuery)) score += 10;
    }
  }
  return score;
}

function chooseExcerptText(section: SourceSection, query: string, queryTokens: readonly string[]): string {
  const variants = searchableTextVariants(section);
  const normalizedQuery = normalizeForSearch(query);
  for (const variant of variants) {
    if (normalizedQuery.length > 0 && normalizeForSearch(variant).includes(normalizedQuery)) return variant;
  }
  for (const token of queryTokens) {
    for (const variant of variants) {
      if (normalizeForSearch(variant).includes(token)) return variant;
    }
  }
  return section.text;
}

function sortSearchCandidates(a: { score: number; reference: SourceReference }, b: { score: number; reference: SourceReference }): number {
  if (b.score !== a.score) return b.score - a.score;
  const kindOrder = HOUSE_BEFORE_HISTORY[a.reference.kind] - HOUSE_BEFORE_HISTORY[b.reference.kind];
  if (kindOrder !== 0) return kindOrder;
  const titleOrder = a.reference.title.localeCompare(b.reference.title);
  if (titleOrder !== 0) return titleOrder;
  return a.reference.id.localeCompare(b.reference.id);
}

class LocalContextRepository implements ArbioStationContextRepository {
  private readonly rootDir: string;
  private readonly fixtureRecords: RuntimeRecord[];
  private readonly storedRecords = new Map<string, RuntimeRecord>();
  private readonly qontextStatus: QontextIntegrationStatus;
  private mutationQueue: Promise<void> = Promise.resolve();

  private constructor(rootDir: string, fixtureRecords: RuntimeRecord[], qontextStatus: QontextIntegrationStatus) {
    this.rootDir = rootDir;
    this.fixtureRecords = fixtureRecords;
    this.qontextStatus = qontextStatus;
  }

  static async create(options: ContextRepositoryOptions): Promise<LocalContextRepository> {
    const requestedRoot = path.resolve(options.dataDir ?? path.join(process.cwd(), '.arbio-station-context'));
    await fs.mkdir(requestedRoot, { recursive: true, mode: 0o700 });
    const rootDir = await fs.realpath(requestedRoot);
    const fixtureRecords = await loadFixtureRecords();
    const repository = new LocalContextRepository(
      rootDir,
      fixtureRecords,
      getQontextIntegrationStatus({ apiKey: options.qontextApiKey, apiUrl: options.qontextApiUrl })
    );
    await repository.loadStore();
    return repository;
  }

  private storeFileName(): string {
    return 'repository-index.json';
  }

  private storePath(): string {
    return assertSafeStorePath(this.rootDir, this.storeFileName());
  }

  private async loadStore(): Promise<void> {
    let raw: string;
    try {
      const stat = await fs.stat(this.storePath());
      if (stat.size > MAX_STORE_SERIALIZED_BYTES) {
        throw new ContextRepositoryError('STORE_LIMIT_EXCEEDED', 'Persisted context repository exceeds the bounded size and was not loaded.');
      }
      raw = await fs.readFile(this.storePath(), 'utf8');
    } catch (error) {
      if (isNodeNotFound(error)) return;
      if (error instanceof ContextRepositoryError) throw error;
      throw new ContextRepositoryError('STORE_UNAVAILABLE', 'Context repository store could not be read.');
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new ContextRepositoryError('STORE_CORRUPT', 'Context repository index is not valid JSON; refusing to overwrite it.');
    }
    if (typeof json === 'object' && json !== null && Array.isArray((json as { records?: unknown }).records) && (json as { records: unknown[] }).records.length > MAX_STORE_RECORDS) {
      throw new ContextRepositoryError('STORE_LIMIT_EXCEEDED', 'Context repository record count exceeds the bounded storage limit and was not loaded.');
    }
    const parsed = repositoryStoreSchema.safeParse(json);
    if (!parsed.success) {
      throw new ContextRepositoryError('STORE_CORRUPT', 'Context repository index failed schema validation; refusing to overwrite it.');
    }
    for (const record of parsed.data.records) {
      this.storedRecords.set(record.document.id, record);
    }
  }

  private async persistStore(): Promise<void> {
    if (this.storedRecords.size > MAX_STORE_RECORDS) {
      throw new ContextRepositoryError('STORE_LIMIT_EXCEEDED', 'Context repository record limit exceeded; the new document was not published.');
    }
    const store = repositoryStoreSchema.parse({
      schemaVersion: 1,
      records: [...this.storedRecords.values()].map(record => storedDocumentRecordSchema.parse(record))
    });
    const serialized = `${JSON.stringify(store, null, 2)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STORE_SERIALIZED_BYTES) {
      throw new ContextRepositoryError('STORE_LIMIT_EXCEEDED', 'Context repository serialized size limit exceeded; the new document was not published.');
    }
    const temporaryName = `${this.storeFileName()}.${randomUUID()}.tmp`;
    const temporaryPath = assertSafeStorePath(this.rootDir, temporaryName);
    const finalPath = this.storePath();
    try {
      await fs.writeFile(temporaryPath, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await fs.rename(temporaryPath, finalPath);
    } catch (error) {
      await fs.unlink(temporaryPath).catch(() => undefined);
      if (error instanceof ContextRepositoryError) throw error;
      throw new ContextRepositoryError('STORE_UNAVAILABLE', 'Context repository store could not be written atomically.');
    }
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private allRecords(): RuntimeRecord[] {
    return [...this.fixtureRecords, ...this.storedRecords.values()];
  }

  async search(query: string, unitId: string): Promise<SourceReference[]> {
    const safeUnitId = validateUnitId(unitId);
    const canonicalUnitId = resolveCanonicalUnitId(safeUnitId);
    if (typeof query !== 'string' || query.length > MAX_SEARCH_QUERY_CHARS || /[\u0000-\u001f\u007f]/u.test(query)) {
      throw new ContextRepositoryError('INVALID_INPUT', 'Search query is empty/control-character unsafe or exceeds the bounded length.');
    }
    const trimmed = query.trim();
    const queryTokens = meaningfulSearchTokens(tokenize(trimmed));
    if (trimmed.length === 0 || queryTokens.length === 0) return [];

    const candidates: { score: number; reference: SourceReference }[] = [];
    for (const record of this.allRecords()) {
      const matchesUnit = record.document.unitId === safeUnitId || record.document.unitId === canonicalUnitId;
      if (!matchesUnit || !record.document.approved) continue;
      for (const section of record.sections) {
        if (!section.publishable) continue;
        const score = scoreSection(section, trimmed, queryTokens);
        if (score <= 0) continue;
        candidates.push({
          score,
          reference: {
            id: sourceReferenceId(record.document.id, section.id),
            title: record.document.title,
            page: section.page,
            unitId: safeUnitId,
            version: record.document.version,
            excerpt: boundedExcerpt(chooseExcerptText(section, trimmed, queryTokens)),
            kind: record.document.kind,
            maySpeak: section.disclosure.maySpeak,
            mayDisplay: section.disclosure.mayDisplay
          }
        });
      }
    }
    return candidates.sort(sortSearchCandidates).slice(0, MAX_SEARCH_RESULTS).map(candidate => candidate.reference);
  }

  async list(unitId: string): Promise<KnowledgeDocument[]> {
    const safeUnitId = validateUnitId(unitId);
    const canonicalUnitId = resolveCanonicalUnitId(safeUnitId);
    return this.allRecords()
      .filter(record => record.document.unitId === safeUnitId || record.document.unitId === canonicalUnitId)
      .map(record => ({ ...clone(record.document), unitId: safeUnitId }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async ingestPdf(bytes: Uint8Array, input: { title: string; unitId: string }): Promise<KnowledgeDocument> {
    if (!(bytes instanceof Uint8Array)) {
      throw new ContextRepositoryError('INVALID_INPUT', 'PDF input must be a Uint8Array.');
    }
    const ingestInput = parseIngestInput(input);
    const contentHash = sha256Hex(bytes);
    const documentId = `pdf-${sha256Hex(`${ingestInput.unitId}\u001f${contentHash}`).slice(0, 24)}`;

    // Extraction is serialized with other repository mutations. A 10 MiB PDF
    // can expand substantially during parsing, and concurrent unbounded parses
    // would otherwise become a local-memory denial-of-service risk.
    return this.enqueueMutation(async () => {
      const existing = this.storedRecords.get(documentId);
      if (existing !== undefined) return clone(existing.document);
      const extraction = await extractPdfText(bytes);

      const createdAt = new Date().toISOString();
      const version = `pdf-sha256-${contentHash.slice(0, 16)}`;
      const kind: KnowledgeDocument['kind'] = 'house';
      const disclosure = DEFAULT_INGEST_DISCLOSURE;
      const pages = extraction.pages.map(page => ({ page: page.page, text: page.text }));
      const textPages = extraction.pages.filter(page => page.extraction === 'text').map(page => page.page);
      const ocrRequiredPages = extraction.pages.filter(page => page.extraction === 'ocr-required').map(page => page.page);
      const allPageNumbers = extraction.pages.map(page => page.page);
      const detailedSections = extraction.pages.flatMap(page => page.extraction === 'text' ? splitPdfPageIntoSections(page.page, page.text, disclosure) : []);
      // The persisted index has a hard 500-section bound. Very paragraph-dense
      // PDFs are compacted deterministically to page-level sections rather than
      // failing with an opaque schema error or silently dropping source text.
      const sections = detailedSections.length <= 500
        ? detailedSections
        : extraction.pages.flatMap(page => {
          if (page.extraction !== 'text') return [];
          const text = collapseWhitespace(page.text);
          return text.length === 0 ? [] : [{
            id: `page-${page.page}-section-1`,
            page: page.page,
            text,
            keywords: [],
            disclosure,
            publishable: true,
            extraction: 'pdf-text' as const
          }];
        });
      const allWarnings = uniqueStrings([
        'default-disclosure-is-staff-private-pending-explicit-operator-review',
        ...(detailedSections.length > 500 ? ['section-index-compacted-to-one-section-per-page'] : []),
        ...extraction.warnings
      ]);
      const warnings = allWarnings.length > 100
        ? [...allWarnings.slice(0, 99), 'additional-extraction-warnings-truncated']
        : allWarnings;
      const document: KnowledgeDocument = {
        id: documentId,
        title: ingestInput.title,
        unitId: ingestInput.unitId,
        version,
        kind,
        pages,
        approved: false,
        createdAt,
        disclosure: documentDisclosureFlags(disclosure)
      };
      const ingestionReport: PdfIngestionReport = {
        documentId,
        contentHash,
        extractor: 'pdfjs-dist-text-only',
        inputBytes: bytes.byteLength,
        pageCount: extraction.pageCount,
        textPages,
        ocrRequiredPages,
        unpublishedPages: allPageNumbers,
        warnings,
        reviewState: 'pending-operator-review'
      };
      const registryEntry: SourceRegistryEntry = {
        id: documentId,
        title: ingestInput.title,
        unitId: ingestInput.unitId,
        version,
        kind,
        approved: false,
        createdAt,
        contentHash,
        synthetic: false,
        origin: 'pdf',
        disclosure,
        historySemantics: undefined,
        pageCount: extraction.pageCount,
        sectionCount: sections.length,
        ocrRequiredPages,
        unpublishedPages: allPageNumbers,
        status: 'pending-review'
      };
      const record: RuntimeRecord = storedDocumentRecordSchema.parse({ document, sections, registryEntry, ingestionReport });

      this.storedRecords.set(documentId, record);
      try {
        await this.persistStore();
      } catch (error) {
        this.storedRecords.delete(documentId);
        throw error;
      }
      return clone(record.document);
    });
  }

  async approve(id: string, unitId: string, disclosure?: DocumentDisclosure): Promise<KnowledgeDocument> {
    const safeUnitId = validateUnitId(unitId);
    const parsedId = safeIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ContextRepositoryError('INVALID_INPUT', 'Document id is unsafe or malformed.');
    }
    const disclosurePatch = parseApprovalDisclosure(disclosure);
    return this.enqueueMutation(async () => {
      const fixture = this.fixtureRecords.find(record => record.document.id === id && record.document.unitId === safeUnitId);
      if (fixture !== undefined) {
        if (!fixture.document.approved) {
          throw new ContextRepositoryError('INVALID_INPUT', 'Curated fixtures cannot be approved through the PDF review path.');
        }
        if (fixture.document.kind === 'history' && (disclosurePatch?.maySpeak === true || disclosurePatch?.mayDisplay === true)) {
          throw new ContextRepositoryError('INVALID_INPUT', 'Curated historical precedent remains staff-private and cannot be approved for guest speech/display.');
        }
        const currentDisclosure = fixture.document.disclosure ?? PRIVATE_DISCLOSURE_FLAGS;
        if (disclosurePatch !== undefined && !sameDisclosureFlags(disclosurePatch, currentDisclosure)) {
          throw new ContextRepositoryError(
            'INVALID_INPUT',
            'Curated fixture disclosure is immutable; the differing approval disclosure was rejected rather than silently ignored.'
          );
        }
        return clone(fixture.document);
      }
      const record = this.storedRecords.get(id);
      if (record === undefined || record.document.unitId !== safeUnitId) {
        throw new ContextRepositoryError('DOCUMENT_NOT_FOUND', 'Document was not found in the requested unit scope.');
      }
      const ingestionReport = record.ingestionReport;
      if (ingestionReport === undefined) {
        throw new ContextRepositoryError('STORE_CORRUPT', 'Stored PDF record is missing its ingestion report.');
      }

      const beforeMutation = clone(record);
      const persistAtomically = async (): Promise<void> => {
        try {
          await this.persistStore();
        } catch (error) {
          this.storedRecords.set(id, beforeMutation);
          throw error;
        }
      };

      // Validate the requested audience decision before mutating approval or OCR
      // review state. Omitting it is not a public disclosure decision.
      const nextDisclosure = approvedDisclosure(record.document.kind, record.registryEntry.disclosure, disclosurePatch);
      const disclosedRecord = withDocumentDisclosure(record, nextDisclosure);

      if (record.document.approved) {
        if (disclosurePatch === undefined) return clone(record.document);
        const reviewedAt = new Date().toISOString();
        const updatedRecord: RuntimeRecord = {
          ...disclosedRecord,
          registryEntry: {
            ...disclosedRecord.registryEntry,
            reviewedAt
          }
        };
        storedDocumentRecordSchema.parse(updatedRecord);
        this.storedRecords.set(id, updatedRecord);
        await persistAtomically();
        return clone(updatedRecord.document);
      }

      if (ingestionReport.textPages.length === 0) {
        const blockedAt = new Date().toISOString();
        const blockedRecord: RuntimeRecord = {
          ...record,
          ingestionReport: {
            ...ingestionReport,
            reviewState: 'blocked-ocr-required',
            approvedAt: undefined
          },
          registryEntry: { ...record.registryEntry, status: 'incomplete-extraction', reviewedAt: blockedAt }
        };
        storedDocumentRecordSchema.parse(blockedRecord);
        this.storedRecords.set(id, blockedRecord);
        await persistAtomically();
        throw new ContextRepositoryError('OCR_REQUIRED', 'All pages require OCR or are empty; approval is blocked rather than fabricating text.');
      }
      const approvedAt = new Date().toISOString();
      const unpublishedPages = ingestionReport.ocrRequiredPages;
      const approvedRecord: RuntimeRecord = {
        ...disclosedRecord,
        document: { ...disclosedRecord.document, approved: true },
        ingestionReport: {
          ...ingestionReport,
          reviewState: 'operator-approved',
          approvedAt,
          unpublishedPages
        },
        registryEntry: {
          ...disclosedRecord.registryEntry,
          approved: true,
          reviewedAt: approvedAt,
          unpublishedPages,
          status: unpublishedPages.length > 0 ? 'incomplete-extraction' : 'active'
        }
      };
      storedDocumentRecordSchema.parse(approvedRecord);
      this.storedRecords.set(id, approvedRecord);
      await persistAtomically();
      return clone(approvedRecord.document);
    });
  }

  async getSourceRegistry(unitId?: string): Promise<SourceRegistryEntry[]> {
    const safeUnitId = unitId === undefined ? undefined : validateUnitId(unitId);
    const canonicalUnitId = safeUnitId === undefined ? undefined : resolveCanonicalUnitId(safeUnitId);
    return this.allRecords()
      .filter(record => safeUnitId === undefined || record.document.unitId === safeUnitId || record.document.unitId === canonicalUnitId)
      .map(record => safeUnitId === undefined ? clone(record.registryEntry) : { ...clone(record.registryEntry), unitId: safeUnitId })
      .sort((a, b) => a.unitId.localeCompare(b.unitId) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }

  async getIngestionReport(documentId: string, unitId: string): Promise<PdfIngestionReport | undefined> {
    const safeUnitId = validateUnitId(unitId);
    const record = this.storedRecords.get(documentId);
    if (record === undefined || record.document.unitId !== safeUnitId || record.ingestionReport === undefined) return undefined;
    return clone(record.ingestionReport);
  }

  getAdapterStatuses(): ContextAdapterStatuses {
    return { qontext: clone(this.qontextStatus) };
  }

  async close(): Promise<void> {
    await this.mutationQueue;
  }
}

export async function createLocalContextRepository(options: ContextRepositoryOptions = {}): Promise<ArbioStationContextRepository> {
  return LocalContextRepository.create(options);
}
