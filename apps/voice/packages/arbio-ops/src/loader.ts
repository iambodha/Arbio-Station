import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ArbioDataset,
  ArbioMeta,
  CleaningRepairJob,
  ConversationRecord,
  EmailRecord,
  KnowledgeRecord,
  PersonRecord,
  PropertyLayerRecord,
  ReservationRecord,
  SituationRecord,
  SmartLocksDataset,
  UnitRecord
} from './types.js';

export const ARBIO_DATA_FILES = {
  meta: '_meta.json',
  properties: 'properties.json',
  units: 'units.json',
  reservations: 'reservations.json',
  knowledge: 'knowledge.json',
  emails: 'emails.json',
  smartLocks: 'smart_locks.json',
  jobs: 'cleaning_and_repairs.json',
  people: 'people.json',
  situations: 'situations.json',
  conversations: 'conversations.json'
} as const;

export const DEFAULT_SNAPSHOT_AT = '2026-11-28T10:00:00+01:00';

export interface LoadArbioDatasetOptions {
  dataDir?: string;
}

/**
 * Resolves the default `fixtures/arbio_data` directory relative to this module,
 * falling back to `process.cwd()/fixtures/arbio_data`.
 */
export function resolveDefaultArbioDataDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, '../../../fixtures/arbio_data'),
    path.resolve(process.cwd(), 'fixtures/arbio_data')
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, ARBIO_DATA_FILES.units))) {
      return candidate;
    }
  }
  return candidates[0]!;
}

/**
 * Validates that `relativePath` resolves strictly inside `baseDir` (no path traversal or null bytes).
 */
export function resolveSafeDataPath(baseDir: string, relativePath: string): string {
  if (!baseDir || baseDir.includes('\0')) {
    throw new Error('Invalid arbio-ops data directory path');
  }
  if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    throw new Error(`Unsafe relative data file path: ${relativePath}`);
  }
  const normalizedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(normalizedBase, relativePath);
  const rel = path.relative(normalizedBase, resolvedTarget);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal detected while resolving "${relativePath}" inside "${normalizedBase}"`);
  }
  return resolvedTarget;
}

function validateDataDirPath(dataDir: string): string {
  if (!dataDir || dataDir.includes('\0')) {
    throw new Error('Invalid arbio-ops dataDir');
  }
  const segments = dataDir.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new Error(`Refusing dataDir containing parent traversal segments: ${dataDir}`);
  }
  return path.resolve(dataDir);
}

function parseJsonFileSync<T>(baseDir: string, fileName: string): T {
  const target = resolveSafeDataPath(baseDir, fileName);
  const raw = readFileSync(target, 'utf8');
  return JSON.parse(raw) as T;
}

async function parseJsonFileAsync<T>(baseDir: string, fileName: string): Promise<T> {
  const target = resolveSafeDataPath(baseDir, fileName);
  const raw = await readFile(target, 'utf8');
  return JSON.parse(raw) as T;
}

/**
 * Synchronously loads all JSON datasets from `fixtures/arbio_data/` (or a custom validated `dataDir`).
 */
export function loadArbioDataset(options?: LoadArbioDatasetOptions): ArbioDataset {
  const baseDir = options?.dataDir ? validateDataDirPath(options.dataDir) : resolveDefaultArbioDataDir();
  return {
    meta: parseJsonFileSync<ArbioMeta>(baseDir, ARBIO_DATA_FILES.meta),
    properties: parseJsonFileSync<PropertyLayerRecord[]>(baseDir, ARBIO_DATA_FILES.properties),
    units: parseJsonFileSync<UnitRecord[]>(baseDir, ARBIO_DATA_FILES.units),
    reservations: parseJsonFileSync<ReservationRecord[]>(baseDir, ARBIO_DATA_FILES.reservations),
    knowledge: parseJsonFileSync<KnowledgeRecord[]>(baseDir, ARBIO_DATA_FILES.knowledge),
    emails: parseJsonFileSync<EmailRecord[]>(baseDir, ARBIO_DATA_FILES.emails),
    smartLocks: parseJsonFileSync<SmartLocksDataset>(baseDir, ARBIO_DATA_FILES.smartLocks),
    jobs: parseJsonFileSync<CleaningRepairJob[]>(baseDir, ARBIO_DATA_FILES.jobs),
    people: parseJsonFileSync<PersonRecord[]>(baseDir, ARBIO_DATA_FILES.people),
    situations: parseJsonFileSync<SituationRecord[]>(baseDir, ARBIO_DATA_FILES.situations),
    conversations: parseJsonFileSync<ConversationRecord[]>(baseDir, ARBIO_DATA_FILES.conversations)
  };
}

/**
 * Asynchronously loads all JSON datasets from `fixtures/arbio_data/` (or a custom validated `dataDir`).
 */
export async function loadArbioDatasetAsync(options?: LoadArbioDatasetOptions): Promise<ArbioDataset> {
  const baseDir = options?.dataDir ? validateDataDirPath(options.dataDir) : resolveDefaultArbioDataDir();
  const [
    meta,
    properties,
    units,
    reservations,
    knowledge,
    emails,
    smartLocks,
    jobs,
    people,
    situations,
    conversations
  ] = await Promise.all([
    parseJsonFileAsync<ArbioMeta>(baseDir, ARBIO_DATA_FILES.meta),
    parseJsonFileAsync<PropertyLayerRecord[]>(baseDir, ARBIO_DATA_FILES.properties),
    parseJsonFileAsync<UnitRecord[]>(baseDir, ARBIO_DATA_FILES.units),
    parseJsonFileAsync<ReservationRecord[]>(baseDir, ARBIO_DATA_FILES.reservations),
    parseJsonFileAsync<KnowledgeRecord[]>(baseDir, ARBIO_DATA_FILES.knowledge),
    parseJsonFileAsync<EmailRecord[]>(baseDir, ARBIO_DATA_FILES.emails),
    parseJsonFileAsync<SmartLocksDataset>(baseDir, ARBIO_DATA_FILES.smartLocks),
    parseJsonFileAsync<CleaningRepairJob[]>(baseDir, ARBIO_DATA_FILES.jobs),
    parseJsonFileAsync<PersonRecord[]>(baseDir, ARBIO_DATA_FILES.people),
    parseJsonFileAsync<SituationRecord[]>(baseDir, ARBIO_DATA_FILES.situations),
    parseJsonFileAsync<ConversationRecord[]>(baseDir, ARBIO_DATA_FILES.conversations)
  ]);

  return {
    meta,
    properties,
    units,
    reservations,
    knowledge,
    emails,
    smartLocks,
    jobs,
    people,
    situations,
    conversations
  };
}

/**
 * Creates a deep-cloned in-memory `ArbioDataset` (useful for unit tests and synthetic scenarios).
 */
export function createInMemoryArbioDataset(overrides?: Partial<ArbioDataset>, base?: ArbioDataset): ArbioDataset {
  const seed: ArbioDataset = base
    ? structuredClone(base)
    : {
        meta: {
          snapshotAt: DEFAULT_SNAPSHOT_AT,
          timezone: 'Europe/Berlin',
          organisationId: 'synthetic-org'
        },
        properties: [],
        units: [],
        reservations: [],
        knowledge: [],
        emails: [],
        smartLocks: { devices: [], accessCodes: [] },
        jobs: [],
        people: [],
        situations: [],
        conversations: []
      };

  return {
    meta: overrides?.meta ? structuredClone(overrides.meta) : seed.meta,
    properties: overrides?.properties ? structuredClone(overrides.properties) : seed.properties,
    units: overrides?.units ? structuredClone(overrides.units) : seed.units,
    reservations: overrides?.reservations ? structuredClone(overrides.reservations) : seed.reservations,
    knowledge: overrides?.knowledge ? structuredClone(overrides.knowledge) : seed.knowledge,
    emails: overrides?.emails ? structuredClone(overrides.emails) : seed.emails,
    smartLocks: overrides?.smartLocks ? structuredClone(overrides.smartLocks) : seed.smartLocks,
    jobs: overrides?.jobs ? structuredClone(overrides.jobs) : seed.jobs,
    people: overrides?.people ? structuredClone(overrides.people) : seed.people,
    situations: overrides?.situations ? structuredClone(overrides.situations) : seed.situations,
    conversations: overrides?.conversations ? structuredClone(overrides.conversations) : seed.conversations
  };
}

// ---- Pure dataset lookup, hierarchy & Berlin-calendar helpers ----

export const LEGACY_UNIT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'kastanienhof-3b': 'unt-a80ad179fd0b'
});

export function getAliasesForUnit(unitId: string): string[] {
  const aliases: string[] = [];
  for (const [alias, target] of Object.entries(LEGACY_UNIT_ALIASES)) {
    if (target === unitId) {
      aliases.push(alias);
    }
  }
  return aliases;
}

export function resolveUnitIdInDataset(dataset: ArbioDataset, unitIdOrAlias: string): string | null {
  const trimmed = unitIdOrAlias.trim();
  if (!trimmed) return null;

  const direct = dataset.units.find((u) => u.resourceId === trimmed);
  if (direct) return direct.resourceId;

  const lower = trimmed.toLowerCase();
  const byRefOrSku = dataset.units.find(
    (u) => u.idReference.toLowerCase() === lower || u.sku.toLowerCase() === lower
  );
  if (byRefOrSku) return byRefOrSku.resourceId;

  const aliasTarget = LEGACY_UNIT_ALIASES[lower];
  if (aliasTarget && dataset.units.some((u) => u.resourceId === aliasTarget)) {
    return aliasTarget;
  }

  return null;
}

export function deriveBuildingName(
  property: Extract<PropertyLayerRecord, { layer: 'property' }>,
  building: Extract<PropertyLayerRecord, { layer: 'building' }>
): string {
  const notes = building.operationalInfo?.notes ?? '';
  if (/vorderhaus|front building/i.test(notes)) {
    return `${property.profile.name} — Vorderhaus`;
  }
  if (/hinterhaus|back building/i.test(notes)) {
    return `${property.profile.name} — Hinterhaus`;
  }
  return property.profile.name;
}

export function resolveUnitHierarchyInDataset(
  dataset: ArbioDataset,
  unitIdOrAlias: string
): import('./types.js').UnitHierarchy | null {
  const resolvedId = resolveUnitIdInDataset(dataset, unitIdOrAlias);
  if (!resolvedId) return null;

  const unit = dataset.units.find((u) => u.resourceId === resolvedId);
  if (!unit) return null;

  const building = dataset.properties.find(
    (p): p is Extract<PropertyLayerRecord, { layer: 'building' }> =>
      p.layer === 'building' && p.pmsId === unit.parent
  );
  if (!building) return null;

  const property = dataset.properties.find(
    (p): p is Extract<PropertyLayerRecord, { layer: 'property' }> =>
      p.layer === 'property' && p.pmsId === building.parent
  );
  if (!property) return null;

  const city = dataset.properties.find(
    (p): p is Extract<PropertyLayerRecord, { layer: 'city' }> =>
      p.layer === 'city' && p.pmsId === property.parent
  );
  if (!city) return null;

  return {
    city,
    property,
    building,
    unit,
    buildingName: deriveBuildingName(property, building),
    propertyName: property.profile.name
  };
}

export function extractBerlinDate(isoOrDate: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) {
    return isoOrDate;
  }
  const date = new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) {
    return DEFAULT_SNAPSHOT_AT.slice(0, 10);
  }
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function addDaysToDate(yyyyMmDd: string, days: number): string {
  const parts = yyyyMmDd.split('-').map(Number);
  const year = parts[0] ?? 2026;
  const month = parts[1] ?? 11;
  const day = parts[2] ?? 28;
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeIsoOffsetTimestamp(iso?: string, fallback: string = DEFAULT_SNAPSHOT_AT): string {
  const candidate = iso ?? fallback;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(candidate)) {
    return candidate;
  }
  const parsed = new Date(candidate);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return fallback;
}

export function isReservationActiveForOccupancy(reservation: ReservationRecord): boolean {
  const state = reservation.lifecycleState.toLowerCase();
  return state !== 'cancelled' && state !== 'canceled';
}

const ACTIVE_STATE_PRIORITY: Readonly<Record<string, number>> = {
  during_stay: 0,
  checked_in: 0,
  active: 1,
  pre_checkin: 2,
  confirmed: 3,
  upcoming: 4,
  completed: 5
};

export function findActiveReservationForUnit(
  dataset: ArbioDataset,
  unitId: string,
  asOfDate: string
): ReservationRecord | null {
  const matches = dataset.reservations
    .filter(
      (r) =>
        r.unitResourceId === unitId &&
        isReservationActiveForOccupancy(r) &&
        r.arrivalDate <= asOfDate &&
        r.departureDate > asOfDate
    )
    .sort((a, b) => {
      const pa = ACTIVE_STATE_PRIORITY[a.lifecycleState.toLowerCase()] ?? 9;
      const pb = ACTIVE_STATE_PRIORITY[b.lifecycleState.toLowerCase()] ?? 9;
      if (pa !== pb) return pa - pb;
      return a.arrivalDate.localeCompare(b.arrivalDate);
    });

  return matches[0] ?? null;
}

export function findDepartingTodayReservation(
  dataset: ArbioDataset,
  unitId: string,
  asOfDate: string
): ReservationRecord | null {
  return (
    dataset.reservations.find(
      (r) =>
        r.unitResourceId === unitId &&
        isReservationActiveForOccupancy(r) &&
        r.departureDate === asOfDate
    ) ?? null
  );
}

export function findNextReservationForUnit(
  dataset: ArbioDataset,
  unitId: string,
  fromDate: string,
  excludeReservationId?: string
): ReservationRecord | null {
  const upcoming = dataset.reservations
    .filter(
      (r) =>
        r.unitResourceId === unitId &&
        r.resourceId !== excludeReservationId &&
        isReservationActiveForOccupancy(r) &&
        r.arrivalDate >= fromDate
    )
    .sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate));
  return upcoming[0] ?? null;
}

export function doesEmailMatchUnit(
  email: EmailRecord,
  hierarchy: import('./types.js').UnitHierarchy
): boolean {
  const haystack = `${email.subject}\n${email.body}\n${email.from.name}\n${email.from.email}`.toLowerCase();
  const propertyName = hierarchy.property.profile.name.toLowerCase();
  const street = hierarchy.property.profile.address.street.toLowerCase();
  const streetStem = street.replace(/\s*(straße|strasse|str\.?|gasse)\b/gi, '').trim();
  const propertyTokens = propertyName.split(/\s+/).filter((t) => t.length >= 4);

  const contactEmails = (hierarchy.property.pointOfContacts ?? [])
    .filter((c) => c.type === 'owner' || c.type === 'property_manager_external')
    .map((c) => c.email.toLowerCase());

  const propertyMatched =
    haystack.includes(propertyName) ||
    (streetStem.length >= 5 && haystack.includes(streetStem)) ||
    propertyTokens.some((tok) => haystack.includes(tok)) ||
    contactEmails.some((ce) => email.from.email.toLowerCase() === ce);

  if (!propertyMatched) return false;

  // Building / wing scoping (e.g., Vorderhaus vs Hinterhaus at Lindenhof)
  const buildingNotes = (hierarchy.building.operationalInfo?.notes ?? '').toLowerCase();
  const isVorderhaus = /vorderhaus|front building/.test(buildingNotes);
  const isHinterhaus = /hinterhaus|back building/.test(buildingNotes);

  const mentionsVorderhaus = /\bvorderhaus\b|\bfront building\b|\bvh\b/.test(haystack);
  const mentionsHinterhaus = /\bhinterhaus\b|\bback building\b|\bhh\b/.test(haystack);

  if (mentionsVorderhaus && !mentionsHinterhaus && isHinterhaus) {
    return false;
  }
  if (mentionsHinterhaus && !mentionsVorderhaus && isVorderhaus) {
    return false;
  }

  // Specific unit scoping: "Top 12", "3. OG", "Studio 11", etc.
  const topMatch = haystack.match(/\btop\s+(\d+)\b/i);
  if (topMatch?.[1]) {
    const unitNumDigits = hierarchy.unit.profile.unitNumber.replace(/\D+/g, '');
    if (unitNumDigits !== topMatch[1]) return false;
  }

  const floorOgMatch = haystack.match(/\b(\d+)\.\s*og\b/i);
  if (floorOgMatch?.[1]) {
    const mentionedFloor = Number(floorOgMatch[1]);
    if (hierarchy.unit.profile.floor !== mentionedFloor) return false;
  }

  const studioMatch = haystack.match(/\b(?:studio|flat|wohnung|apartment|apt\.?)\s+(\d+(?:\.\d+)?)\b/i);
  if (studioMatch?.[1]) {
    const target = studioMatch[1];
    const unitNum = hierarchy.unit.profile.unitNumber.toLowerCase().replace(/^top\s+/, '');
    if (unitNum !== target && Number(unitNum) !== Number(target)) {
      return false;
    }
  }

  return true;
}

