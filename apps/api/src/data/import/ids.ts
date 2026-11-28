import { createHash } from 'node:crypto';
import type { TenantId } from '@arbio-station/contracts';
import { canonicalJson } from '../../store/canonical-json.js';

/**
 * Deterministic ids for imported rows: the same pack always yields the same ids, so a re-run
 * updates nothing (D-002). Station-minted prefixes follow ADR 0005 (`<prefix>_<[0-9a-z]>`);
 * pack-mastered ids (`rsv-`, `unt-`, `kne-`, ...) are kept unchanged.
 */

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/** 32 hex chars of sha256 over the parts. */
export const stableHex = (...parts: readonly string[]): string =>
  sha256Hex(parts.join('|')).slice(0, 32);

/** `sha256:<hex>` of the canonical JSON of a value (Dates become ISO strings). */
export const contentHash = (value: unknown): string =>
  `sha256:${sha256Hex(canonicalJson(toJson(value)))}`;

/** Deep copy with Dates → ISO strings and undefined members dropped (canonicalJson input). */
export const toJson = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = toJson(v);
    return out;
  }
  return value;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tenant decision (SEC-001): the data pack is ONE tenant, minted deterministically from
 * `_meta.organisationId` as `ten_` + its 32 hex digits (dashes removed, lower case). The mapping
 * is reversible and stable across re-imports and machines:
 * 7f3c2a10-5b8e-4c61-9d2f-0a1b2c3d4e5f → ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f.
 */
export const tenantIdFromOrganisationId = (organisationId: string): TenantId => {
  if (!UUID.test(organisationId)) throw new Error('organisationId must be a UUID');
  return `ten_${organisationId.replace(/-/g, '').toLowerCase()}` as TenantId;
};

const uuidBody = (uuid: string): string => {
  if (!UUID.test(uuid)) throw new Error('expected a UUID');
  return uuid.replace(/-/g, '').toLowerCase();
};

/** Pack conversation UUID → contract ConversationId (`cnv_` + 32 hex). */
export const conversationIdOf = (uuid: string): string => `cnv_${uuidBody(uuid)}`;
/** Pack message UUID → contract TurnId (`trn_` + 32 hex). */
export const turnIdOf = (uuid: string): string => `trn_${uuidBody(uuid)}`;

export const guestIdOf = (tenantId: string, identityKey: string): string =>
  `gst_${stableHex(tenantId, 'guest', identityKey)}`;
export const sourceIdOf = (tenantId: string, recordTable: string, recordId: string): string =>
  `src_${stableHex(tenantId, 'source', recordTable, recordId)}`;
export const evidenceIdOf = (tenantId: string, sourceId: string, path: string): string =>
  `evd_${stableHex(tenantId, 'evidence', sourceId, path)}`;
export const contactIdOf = (tenantId: string, key: string): string =>
  `ctc_${stableHex(tenantId, 'contact', key)}`;
export const importBatchIdOf = (tenantId: string, packChecksum: string): string =>
  `imp_${stableHex(tenantId, 'import', packChecksum)}`;
