import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  type AccessSecretCipher,
  accessSecretId,
  placeholderPattern,
} from '../../db/access-secrets.js';
import type { Db } from '../../db/client.js';
import {
  type AccessSecretKind,
  accessSecrets,
  type SecretOccurrence,
  type SourceLineage,
} from '../../db/evidence-schema.js';
import { contentHash } from './ids.js';
import { type DictionaryEntry, detectSecretsInText, SecretDictionary } from './scrub.js';
import { statusAt } from './secrets.js';

/**
 * The importer's secret pipeline for runtime writes (SEC-005): history resolutions, feedback and
 * any later writer of free text. Same detectors (`detectSecretsInText`), same dictionary
 * replacement (`SecretDictionary`), same vault ids (`detected:<fingerprint>`) and the same
 * cipher as `scrubPack`, plus a lookup of the tenant's EXISTING vault values by keyed
 * fingerprint, so a known code is replaced even without any context ("it says 482913").
 *
 * Call it before anything is stored, hashed, indexed or returned; only its output may be
 * persisted. New values are sealed here and stored through `record_access_secret()` (0008).
 */

export interface RuntimeScrubScope {
  /** Table and record id the text will be stored under (vault occurrence locations). */
  readonly table: string;
  readonly recordId: string;
  readonly reservationId?: string | null;
  readonly unitId?: string | null;
  /** Hierarchy nodes of the record, most specific first (unit, building, property, city). */
  readonly nodeIds?: readonly string[];
  readonly timeZone?: string;
  readonly contextHint?: string;
}

export interface RuntimeScrubResult<K extends string> {
  readonly fields: Readonly<Record<K, string>>;
  /** Vault ids now referenced by placeholders in `fields`. */
  readonly secretIds: readonly string[];
  readonly placeholders: number;
}

export interface SecretScrubber {
  /** `db` may be a transaction, so the vault rows commit or roll back with the record. */
  scrub<K extends string>(
    db: Db,
    tenantId: string,
    scope: RuntimeScrubScope,
    fields: Readonly<Record<K, string>>,
  ): Promise<RuntimeScrubResult<K>>;
}

const PLACEHOLDER_SPLIT = /⟦secret:[a-z_]+:sec_[0-9a-f]{32}⟧/u;
const LEADING = /^[("'*[{<]+/u;
const TRAILING = /[.,;:!?)"'*\]}>#]+$/u;

/** Tokens a stored vault value could be equal to (values are matched on token boundaries). */
export const candidateTokens = (text: string): string[] => {
  const out = new Set<string>();
  for (const part of text.split(PLACEHOLDER_SPLIT)) {
    for (const chunk of part.split(/\s+/u)) {
      if (chunk.length < 4) continue;
      out.add(chunk);
      const trimmed = chunk.replace(LEADING, '').replace(TRAILING, '');
      if (trimmed.length >= 4) out.add(trimmed);
      for (const m of chunk.matchAll(/\p{N}{4,8}/gu)) out.add(m[0]);
    }
  }
  return [...out];
};

const LOOKUP_CHUNK = 500;

export const createSecretScrubber = (deps: {
  readonly cipher: AccessSecretCipher;
  readonly now?: () => Date;
}): SecretScrubber => {
  const { cipher } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    scrub: async <K extends string>(
      db: Db,
      tenantId: string,
      scope: RuntimeScrubScope,
      fields: Readonly<Record<K, string>>,
    ): Promise<RuntimeScrubResult<K>> => {
      const entries = Object.entries(fields) as [K, string][];
      const dict = new SecretDictionary();
      const fresh = new Map<
        string,
        DictionaryEntry & { validFrom: Date | null; validUntil: Date | null }
      >();

      // 1. Values already in the tenant's vault, by keyed fingerprint (never by plaintext).
      const byFingerprint = new Map<string, string>();
      for (const [, text] of entries) {
        for (const token of candidateTokens(text)) {
          byFingerprint.set(cipher.fingerprint(tenantId, token), token);
        }
      }
      const fingerprints = [...byFingerprint.keys()];
      for (let i = 0; i < fingerprints.length; i += LOOKUP_CHUNK) {
        const rows = await db
          .select({
            id: accessSecrets.id,
            kind: accessSecrets.kind,
            origin: accessSecrets.origin,
            reservationId: accessSecrets.reservationId,
            unitId: accessSecrets.unitId,
            nodeId: accessSecrets.nodeId,
            fingerprint: accessSecrets.valueFingerprint,
          })
          .from(accessSecrets)
          .where(
            and(
              eq(accessSecrets.tenantId, tenantId),
              inArray(accessSecrets.valueFingerprint, fingerprints.slice(i, i + LOOKUP_CHUNK)),
            ),
          );
        for (const r of rows) {
          const value = byFingerprint.get(r.fingerprint);
          if (!value) continue;
          dict.add({
            id: r.id,
            kind: r.kind as AccessSecretKind,
            value,
            origin: r.origin as DictionaryEntry['origin'],
            reservationId: r.reservationId,
            unitId: r.unitId,
            nodeId: r.nodeId,
          });
        }
      }

      // 2. New values found by context, vaulted under the importer's id scheme.
      for (const [, text] of entries) {
        for (const hit of detectSecretsInText(text, {
          ...(scope.timeZone ? { timeZone: scope.timeZone } : {}),
          ...(scope.contextHint ? { contextHint: scope.contextHint } : {}),
        })) {
          if (dict.has(hit.value)) continue;
          const entry = {
            id: accessSecretId(tenantId, `detected:${cipher.fingerprint(tenantId, hit.value)}`),
            kind: hit.kind,
            value: hit.value,
            origin: 'detected' as const,
            reservationId: scope.reservationId ?? null,
            unitId: scope.unitId ?? null,
            nodeId: scope.nodeIds?.[0] ?? null,
            validFrom: hit.validFrom,
            validUntil: hit.validUntil,
          };
          dict.add(entry);
          fresh.set(entry.value, entry);
        }
      }

      // 3. Replace every known value in every field.
      const hint = {
        reservationIds: scope.reservationId ? [scope.reservationId] : [],
        unitIds: scope.unitId ? [scope.unitId] : [],
        nodeIds: [...(scope.nodeIds ?? [])],
      };
      const occurrences = new Map<string, SecretOccurrence[]>();
      let placeholders = 0;
      const out = {} as Record<K, string>;
      for (const [key, text] of entries) {
        const { text: replaced, replaced: hits } = dict.replace(text, hint);
        out[key] = replaced;
        for (const h of hits) {
          placeholders += h.count;
          const list = occurrences.get(h.secretId) ?? [];
          list.push({ table: scope.table, recordId: scope.recordId, path: `/${key}` });
          occurrences.set(h.secretId, list);
        }
      }

      // 4. Persist: new rows sealed here; known rows only gain occurrence locations.
      for (const value of dict.values()) {
        const fromVault = !fresh.has(value);
        for (const entry of dict.entriesFor(value)) {
          const locations = occurrences.get(entry.id);
          if (!locations) continue;
          const f = fresh.get(value);
          const lineage: SourceLineage = {
            sourceSystem: 'station',
            sourceFile: null,
            sourceRecordId: scope.recordId,
            sourcePath: null,
            snapshotAt: null,
            importBatchId: null,
            contentSha256: contentHash({ id: entry.id, kind: entry.kind }).slice('sha256:'.length),
          };
          const validFrom = fromVault ? null : (f?.validFrom ?? null);
          const validUntil = fromVault ? null : (f?.validUntil ?? null);
          await db.execute(
            sql`select record_access_secret(${tenantId}, ${entry.id}, ${entry.kind}, ${entry.origin},
              ${entry.reservationId}, ${entry.unitId}, ${entry.nodeId},
              ${validFrom?.toISOString() ?? null}::timestamptz, ${validUntil?.toISOString() ?? null}::timestamptz,
              ${statusAt(validFrom, validUntil, now())}, ${cipher.seal(entry.id, value)},
              ${cipher.fingerprint(tenantId, value)}, ${cipher.keyVersion},
              ${JSON.stringify(locations)}::jsonb, ${JSON.stringify(lineage)}::jsonb)`,
          );
        }
      }

      const secretIds = new Set<string>();
      for (const text of Object.values(out) as string[]) {
        for (const m of text.matchAll(placeholderPattern())) secretIds.add(m[2] as string);
      }
      return { fields: out, secretIds: [...secretIds], placeholders };
    },
  };
};
