import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArbioPack } from '@arbio-station/tickets';
import type { AccessSecretCipher } from '../../db/access-secrets.js';
import type { Db } from '../../db/client.js';
import {
  type AccessSecretKind,
  accessSecrets,
  contacts,
  conversations,
  conversationTurns,
  devices,
  emails,
  evalSituations,
  evidence,
  guests,
  historicalResolutions,
  importRuns,
  knowledgeArticles,
  knowledgeLinks,
  knowledgeRevisions,
  properties,
  propertyContacts,
  reservations,
  sources,
  tenants,
  unitEquipment,
  units,
  workOrderAssignees,
  workOrders,
} from '../../db/evidence-schema.js';
import { buildEvidence } from './evidence-builder.js';
import { contentHash, importBatchIdOf, sha256Hex, tenantIdFromOrganisationId } from './ids.js';
import { buildPackIndex } from './pack-index.js';
import type { ArbioPack } from './pack-types.js';
import { scrubPack } from './secrets.js';
import { type Staged, transformPack } from './transform.js';
import { type TableReport, upsertStaged, type WriteContext } from './write.js';

/** The pack's files (same set as packages/tickets PACK_FILES). Read-only. */
export const PACK_FILE_NAMES = [
  '_meta.json',
  'properties.json',
  'units.json',
  'reservations.json',
  'conversations.json',
  'knowledge.json',
  'people.json',
  'cleaning_and_repairs.json',
  'smart_locks.json',
  'emails.json',
  'situations.json',
] as const;

export interface ImportReport {
  readonly tenantId: string;
  readonly importBatchId: string;
  readonly snapshotAt: string;
  /** sha256 over the per-file checksums. */
  readonly packChecksum: string;
  readonly files: Readonly<Record<string, { readonly sha256: string; readonly bytes: number }>>;
  readonly tables: Readonly<Record<string, TableReport>>;
  readonly secrets: {
    readonly vaulted: number;
    readonly structured: number;
    readonly detectedInText: number;
    readonly byKind: Readonly<Partial<Record<AccessSecretKind, number>>>;
    /** Placeholders written into stored text/records. */
    readonly placeholders: number;
  };
  /** false when the run inserted or updated nothing (idempotent re-run). */
  readonly changed: boolean;
  readonly warnings: readonly string[];
}

export interface ImportOptions {
  /** Data pack directory (e.g. <repo>/arbio_data/data). Never written to. */
  readonly dataDir: string;
  readonly cipher: AccessSecretCipher;
}

export class PackPathError extends Error {
  constructor() {
    super('pack file path escapes the data directory');
    this.name = 'PackPathError';
  }
}

const assertInside = (root: string, path: string): void => {
  const rel = relative(root, path);
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) throw new PackPathError();
};

/**
 * Resolves a pack file inside `dataDir` lexically and refuses anything that would land outside
 * it (`..` segments, absolute names, other drives). See `resolvePackFile` for the symlink check.
 */
export const packFilePath = (dataDir: string, name: string): string => {
  const root = resolve(dataDir);
  const path = resolve(root, name);
  assertInside(root, path);
  return path;
};

/**
 * The real path of a pack file, symlink-safe: the lexical check above, then `realpath` of both
 * the data directory and the file, and the real file must still be inside the real directory
 * (a symlink in the pack pointing elsewhere is refused). The returned path is the one to read.
 */
export const resolvePackFile = async (dataDir: string, name: string): Promise<string> => {
  const lexical = packFilePath(dataDir, name);
  const root = await realpath(resolve(dataDir));
  const real = await realpath(lexical);
  assertInside(root, real);
  return real;
};

type PackFileName = (typeof PACK_FILE_NAMES)[number];

/** Reads every pack file once through `resolvePackFile`; checksums and parsing use these bytes. */
const readPackFiles = async (dir: string) => {
  const files = new Map<PackFileName, { sha256: string; bytes: number }>();
  const json = new Map<PackFileName, unknown>();
  for (const name of PACK_FILE_NAMES) {
    const bytes = await readFile(await resolvePackFile(dir, name));
    files.set(name, { sha256: `sha256:${createHashHex(bytes)}`, bytes: bytes.length });
    json.set(name, JSON.parse(bytes.toString('utf8')));
  }
  const packChecksum = `sha256:${sha256Hex(
    PACK_FILE_NAMES.map((n) => `${n}=${files.get(n)?.sha256 ?? ''}`).join('\n'),
  )}`;
  return {
    files: Object.fromEntries(files),
    packChecksum,
    pack: parseArbioPack(Object.fromEntries(json)),
  };
};

/** sha256 of the raw bytes (not decoded text), so CRLF/LF differences show up. */
const createHashHex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Drops references to records missing from the pack (with a warning) so FKs hold. */
const checkReferences = (pack: ArbioPack, warnings: string[]): ArbioPack => {
  const reservationIds = new Set(pack.reservations.map((r) => r.resourceId));
  const unitIds = new Set(pack.units.map((u) => u.resourceId));
  const jobs = pack.jobs.map((j) => {
    if (j.reservationResourceId && !reservationIds.has(j.reservationResourceId)) {
      warnings.push(`work order ${j.jobId}: unknown reservation, link dropped`);
      return { ...j, reservationResourceId: null };
    }
    return j;
  });
  const conversations = pack.conversations.filter((c) => {
    if (reservationIds.has(c.reservationResourceId)) return true;
    warnings.push(`conversation ${c.id}: unknown reservation, skipped`);
    return false;
  });
  const reservations = pack.reservations.filter((r) => {
    if (unitIds.has(r.unitResourceId)) return true;
    warnings.push(`reservation ${r.resourceId}: unknown unit, skipped`);
    return false;
  });
  return { ...pack, jobs, conversations, reservations };
};

/**
 * Imports the Arbio data pack into the evidence tables (D-002). Deterministic and idempotent:
 * ids, ciphertexts and content hashes depend only on the pack and the vault key, so a re-run
 * reports `changed: false`. Runs in one transaction. Secrets are vaulted and replaced by
 * placeholders before any row is built (SEC-005); nothing here logs a value.
 */
export const importArbioPack = async (db: Db, options: ImportOptions): Promise<ImportReport> => {
  const warnings: string[] = [];
  const { files, packChecksum, pack } = await readPackFiles(options.dataDir);
  const original = checkReferences(pack, warnings);
  const meta = original.meta as Record<string, unknown>;
  const organisationId = typeof meta.organisationId === 'string' ? meta.organisationId : '';
  const tenantId = tenantIdFromOrganisationId(organisationId);
  const snapshotAt = new Date(original.meta.snapshotAt);
  const importBatchId = importBatchIdOf(tenantId, packChecksum);

  const originalIndex = buildPackIndex(original);
  const scrubbed = scrubPack(original, {
    tenantId,
    snapshotAt,
    fingerprint: (value) => options.cipher.fingerprint(tenantId, value),
    chainOfUnit: originalIndex.chainOfUnit,
    unitOfReservation: originalIndex.unitOfReservation,
    countryOfNode: originalIndex.countryOfNode,
  });
  const index = buildPackIndex(scrubbed.pack);
  const wifiSecretIdOfUnit = new Map(
    scrubbed.vault
      .filter((v) => v.kind === 'wifi_password' && v.origin === 'structured' && v.unitId)
      .map((v) => [v.unitId as string, v.id]),
  );
  const ops = transformPack(scrubbed.pack, index, { tenantId, wifiSecretIdOfUnit });
  const ev = buildEvidence(scrubbed.pack, index, ops, { tenantId, snapshotAt });

  const codeRecords = new Map(
    scrubbed.pack.smartLocks.accessCodes.map((c, i) => [c.resourceId, { record: c, ordinal: i }]),
  );
  const vaultRows: Staged<Record<string, unknown>>[] = scrubbed.vault.map((v) => ({
    values: {
      id: v.id,
      kind: v.kind,
      origin: v.origin,
      externalRef: v.externalRef,
      deviceId: v.deviceId,
      reservationId: v.reservationId,
      unitId: v.unitId,
      nodeId: v.nodeId,
      validFrom: v.validFrom,
      validUntil: v.validUntil,
      status: v.status,
      valueCiphertext: options.cipher.seal(v.id, v.value),
      valueFingerprint: options.cipher.fingerprint(tenantId, v.value),
      keyVersion: options.cipher.keyVersion,
      occurrences: [...v.occurrences],
      ...(v.kind === 'access_code' && v.origin === 'structured' && v.externalRef
        ? {
            ordinal: codeRecords.get(v.externalRef)?.ordinal ?? 0,
            packRecord: (codeRecords.get(v.externalRef)?.record ?? null) as Record<
              string,
              unknown
            > | null,
          }
        : { ordinal: 0, packRecord: null }),
    },
    file: v.origin === 'structured' ? 'structured field' : 'free text',
    recordId: v.externalRef,
    path: null,
  }));

  const ctx: WriteContext = { tenantId, importBatchId, snapshotAt: snapshotAt.toISOString() };
  const tables: Record<string, TableReport> = {};
  const metaJson = JSON.parse(JSON.stringify(scrubbed.pack.meta)) as Record<string, unknown>;
  await db.transaction(async (tx) => {
    const lineage = {
      sourceSystem: 'arbio_data_pack' as const,
      sourceFile: '_meta.json',
      sourceRecordId: organisationId,
      sourcePath: null,
      snapshotAt: ctx.snapshotAt,
      importBatchId,
      contentSha256: contentHash({ organisationId }).slice(7),
    };
    await tx
      .insert(tenants)
      .values({
        id: tenantId,
        slug: `arbio-${organisationId.slice(0, 8)}`,
        name: 'Arbio',
        externalOrgId: organisationId,
        defaultTimezone: original.meta.timezone,
        defaultLanguage: 'de',
        runtimeMode: 'simulation',
        sourceLineage: lineage,
      })
      .onConflictDoNothing();
    const w = async (
      name: string,
      table: Parameters<typeof upsertStaged>[1],
      rows: readonly Staged<object>[],
      keys: string[],
    ) => {
      tables[name] = await upsertStaged(
        tx,
        table,
        rows as Staged<Record<string, unknown>>[],
        ['tenantId', ...keys],
        ctx,
      );
    };
    await w(
      'import_runs',
      importRuns,
      [
        {
          values: {
            id: importBatchId,
            snapshotAt,
            packChecksum,
            meta: metaJson,
            fileChecksums: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.sha256])),
          },
          file: null,
          recordId: importBatchId,
          path: null,
        },
      ],
      ['id'],
    );
    await w('properties', properties, ops.properties, ['id']);
    await w('units', units, ops.units, ['id']);
    await w('unit_equipment', unitEquipment, ops.unitEquipment, ['id']);
    await w('guests', guests, ops.guests, ['id']);
    await w('reservations', reservations, ops.reservations, ['id']);
    await w('conversations', conversations, ops.conversations, ['id']);
    await w('conversation_turns', conversationTurns, ops.conversationTurns, ['id', 'revision']);
    await w('contacts', contacts, ops.contacts, ['id']);
    await w('property_contacts', propertyContacts, ops.propertyContacts, [
      'nodeId',
      'contactId',
      'role',
    ]);
    await w('work_orders', workOrders, ops.workOrders, ['id']);
    await w('work_order_assignees', workOrderAssignees, ops.workOrderAssignees, [
      'workOrderId',
      'contactId',
    ]);
    await w('devices', devices, ops.devices, ['id']);
    await w('knowledge_articles', knowledgeArticles, ops.knowledgeArticles, ['id']);
    await w('knowledge_revisions', knowledgeRevisions, ops.knowledgeRevisions, [
      'articleId',
      'revision',
    ]);
    await w('knowledge_links', knowledgeLinks, ops.knowledgeLinks, ['articleId', 'resourceId']);
    await w('emails', emails, ops.emails, ['id']);
    await w('eval_situations', evalSituations, ops.evalSituations, ['id']);
    await w('access_secrets', accessSecrets, vaultRows, ['id']);
    await w('sources', sources, ev.sources, ['id']);
    await w('evidence', evidence, ev.evidence, ['id']);
    await w('historical_resolutions', historicalResolutions, ev.historicalResolutions, ['id']);
  });

  const byKind: Partial<Record<AccessSecretKind, number>> = {};
  for (const v of scrubbed.vault) byKind[v.kind] = (byKind[v.kind] ?? 0) + 1;
  const changed = Object.values(tables).some((t) => t.inserted > 0 || t.updated > 0);
  return {
    tenantId,
    importBatchId,
    snapshotAt: snapshotAt.toISOString(),
    packChecksum,
    files,
    tables,
    secrets: {
      vaulted: scrubbed.vault.length,
      structured: scrubbed.vault.filter((v) => v.origin === 'structured').length,
      detectedInText: scrubbed.vault.filter((v) => v.origin === 'detected').length,
      byKind,
      placeholders: scrubbed.placeholders,
    },
    changed,
    warnings,
  };
};
