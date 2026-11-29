import { accessSecretId, secretPlaceholder } from '../../db/access-secrets.js';
import type { AccessSecretKind, SecretOccurrence } from '../../db/evidence-schema.js';
import type { ArbioPack } from './pack-types.js';
import {
  type DictionaryEntry,
  detectSecretsInText,
  forEachString,
  mapStrings,
  OccurrenceLog,
  type ScopeHint,
  SecretDictionary,
} from './scrub.js';

/**
 * Pack-level secret handling: collect every structured secret, detect the rest in free text,
 * and return a deep copy of the pack where every secret is a placeholder. The plaintext values
 * only leave this module inside `VaultCandidate.value`, which the writer encrypts immediately.
 */

export interface VaultCandidate {
  readonly id: string;
  readonly kind: AccessSecretKind;
  readonly origin: 'structured' | 'detected';
  readonly externalRef: string | null;
  readonly deviceId: string | null;
  readonly reservationId: string | null;
  readonly unitId: string | null;
  readonly nodeId: string | null;
  readonly validFrom: Date | null;
  readonly validUntil: Date | null;
  readonly status: string;
  /** Plaintext. Encrypt before storing; never log. */
  readonly value: string;
  readonly occurrences: readonly SecretOccurrence[];
}

export interface ScrubbedPack {
  readonly pack: ArbioPack;
  readonly vault: readonly VaultCandidate[];
  /** Placeholders written into the scrubbed copy (structured fields + free text). */
  readonly placeholders: number;
}

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec => (v !== null && typeof v === 'object' ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** One file's records with the table they land in, their id and their scope. */
interface RecordRef {
  readonly table: string;
  readonly recordId: string;
  readonly value: unknown;
  readonly hint: ScopeHint;
  readonly contextHint: string;
  readonly timeZone: string;
  readonly set: (scrubbed: unknown) => void;
}

const TZ_BY_COUNTRY: Record<string, string> = { DE: 'Europe/Berlin', AT: 'Europe/Vienna' };

export interface ScrubOptions {
  readonly tenantId: string;
  readonly snapshotAt: Date;
  /** Keyed blind index (the vault's fingerprint), used for ids of detected secrets. */
  readonly fingerprint: (value: string) => string;
  /** unit → [unit, building, property, city] (most specific first). */
  readonly chainOfUnit: (unitId: string) => readonly string[];
  readonly unitOfReservation: (reservationId: string) => string | undefined;
  readonly countryOfNode: (nodeId: string) => string | undefined;
}

export const statusAt = (from: Date | null, until: Date | null, at: Date): string => {
  if (until && until.getTime() <= at.getTime()) return 'expired';
  if (from && from.getTime() > at.getTime()) return 'scheduled';
  return from || until ? 'active' : 'unknown';
};

export const scrubPack = (pack: ArbioPack, options: ScrubOptions): ScrubbedPack => {
  const { tenantId } = options;
  const dict = new SecretDictionary();
  const candidates = new Map<string, Omit<VaultCandidate, 'occurrences'>>();
  const log = new OccurrenceLog();
  let placeholders = 0;

  const register = (c: Omit<VaultCandidate, 'occurrences'>) => {
    if (c.value.trim().length < 4 || candidates.has(c.id)) return;
    candidates.set(c.id, c);
    const entry: DictionaryEntry = {
      id: c.id,
      kind: c.kind,
      value: c.value,
      origin: c.origin,
      reservationId: c.reservationId,
      unitId: c.unitId,
      nodeId: c.nodeId,
    };
    dict.add(entry);
  };

  // 1. Structured secrets ----------------------------------------------------------------------
  const stepSecret = (step: unknown, nodeId: string, unitId: string | null) => {
    const s = asRec(step);
    const lock = asRec(s.lock);
    const code = str(lock.defaultCode);
    const lockId = str(lock.smartLockResourceId);
    if (!code) return;
    const stepId = str(s.resourceId) ?? `${nodeId}:${String(s.order)}`;
    register({
      id: accessSecretId(tenantId, `default_code:${stepId}`),
      kind: lock.storageType === 'keybox' ? 'keybox_code' : 'door_code',
      origin: 'structured',
      externalRef: stepId,
      deviceId: lockId,
      reservationId: null,
      unitId,
      nodeId,
      validFrom: null,
      validUntil: null,
      status: 'unknown',
      value: code,
    });
  };
  for (const layer of pack.propertyLayers) {
    for (const step of layer.accessInfo?.checkInSteps ?? [])
      stepSecret(step, layer.resourceId, null);
  }
  for (const unit of pack.units) {
    for (const step of unit.accessInfo?.checkInSteps ?? [])
      stepSecret(step, unit.resourceId, unit.resourceId);
    const wifi = asRec(asRec(unit.profile).wifiDetails);
    const password = str(wifi.password);
    if (password) {
      register({
        id: accessSecretId(tenantId, `wifi_password:${unit.resourceId}`),
        kind: 'wifi_password',
        origin: 'structured',
        externalRef: unit.resourceId,
        deviceId: null,
        reservationId: null,
        unitId: unit.resourceId,
        nodeId: unit.resourceId,
        validFrom: null,
        validUntil: null,
        status: 'active',
        value: password,
      });
    }
  }
  for (const code of pack.smartLocks.accessCodes) {
    register({
      id: accessSecretId(tenantId, `access_code:${code.resourceId}`),
      kind: 'access_code',
      origin: 'structured',
      externalRef: code.resourceId,
      deviceId: code.smartLockResourceId,
      reservationId: code.reservationResourceId,
      unitId: options.unitOfReservation(code.reservationResourceId) ?? null,
      nodeId: null,
      validFrom: new Date(code.validFrom),
      validUntil: new Date(code.validUntil),
      status: code.status,
      value: code.code,
    });
  }

  // 2. Every record with its scope (deterministic order) --------------------------------------
  const out: Record<string, unknown> = { ...pack };
  const refs: RecordRef[] = [];
  const unitHint = (unitId: string | undefined, reservationIds: string[] = []): ScopeHint => {
    const chain = unitId ? options.chainOfUnit(unitId) : [];
    return { reservationIds, unitIds: unitId ? [unitId] : [], nodeIds: [...chain] };
  };
  const tzOfUnit = (unitId: string | undefined) => {
    const chain = unitId ? options.chainOfUnit(unitId) : [];
    const city = chain[chain.length - 1];
    return TZ_BY_COUNTRY[(city && options.countryOfNode(city)) ?? 'DE'] ?? 'Europe/Berlin';
  };
  const list = <T>(
    key: keyof ArbioPack,
    items: readonly T[],
    f: (item: T, i: number) => Omit<RecordRef, 'set' | 'value'>,
  ) => {
    const copy: unknown[] = [...items];
    out[key] = copy;
    items.forEach((item, i) => {
      refs.push({ ...f(item, i), value: item, set: (v) => (copy[i] = v) });
    });
  };

  list('propertyLayers', pack.propertyLayers, (l) => ({
    table: 'properties',
    recordId: l.resourceId,
    hint: { nodeIds: [l.resourceId] },
    contextHint: '',
    timeZone: TZ_BY_COUNTRY[options.countryOfNode(l.resourceId) ?? 'DE'] ?? 'Europe/Berlin',
  }));
  list('units', pack.units, (u) => ({
    table: 'units',
    recordId: u.resourceId,
    hint: unitHint(u.resourceId),
    contextHint: '',
    timeZone: tzOfUnit(u.resourceId),
  }));
  list('reservations', pack.reservations, (r) => ({
    table: 'reservations',
    recordId: r.resourceId,
    hint: unitHint(r.unitResourceId, [r.resourceId]),
    contextHint: '',
    timeZone: tzOfUnit(r.unitResourceId),
  }));
  list('conversations', pack.conversations, (c) => {
    const unitId = options.unitOfReservation(c.reservationResourceId);
    return {
      table: 'conversations',
      recordId: c.id,
      hint: unitHint(unitId, [c.reservationResourceId]),
      contextHint: '',
      timeZone: tzOfUnit(unitId),
    };
  });
  list('knowledge', pack.knowledge, (k) => {
    const ids = k.links.map((l) => l.resourceId);
    return {
      table: 'knowledge_articles',
      recordId: k.resourceId,
      hint: { unitIds: ids.filter((id) => id.startsWith('unt-')), nodeIds: ids },
      contextHint: k.latestRevision.title,
      timeZone: 'Europe/Berlin',
    };
  });
  list('people', pack.people, (p) => ({
    table: 'contacts',
    recordId: p._id,
    hint: {},
    contextHint: '',
    timeZone: 'Europe/Berlin',
  }));
  list('jobs', pack.jobs, (j) => ({
    table: 'work_orders',
    recordId: String(j.jobId),
    hint: unitHint(j.unitResourceId, j.reservationResourceId ? [j.reservationResourceId] : []),
    contextHint: j.name,
    timeZone: tzOfUnit(j.unitResourceId),
  }));
  list('emails', pack.emails, (e) => ({
    table: 'emails',
    recordId: e.id,
    hint: {},
    contextHint: e.subject,
    timeZone: 'Europe/Berlin',
  }));
  list('situations', pack.situations, (s) => ({
    table: 'eval_situations',
    recordId: s.id,
    hint: {
      reservationIds: [...(s.refs.reservationResourceIds ?? [])],
      unitIds: [...(s.refs.unitResourceIds ?? [])],
    },
    contextHint: '',
    timeZone: 'Europe/Berlin',
  }));
  const devices: unknown[] = [...pack.smartLocks.devices];
  for (const [i, d] of pack.smartLocks.devices.entries()) {
    refs.push({
      table: 'devices',
      recordId: d.resourceId,
      value: d,
      hint: {},
      contextHint: '',
      timeZone: 'Europe/Berlin',
      set: (v) => {
        devices[i] = v;
      },
    });
  }

  // 3. Detect secrets in free text (values not already known) ---------------------------------
  for (const ref of refs) {
    forEachString(ref.value, (text) => {
      for (const hit of detectSecretsInText(text, {
        timeZone: ref.timeZone,
        contextHint: ref.contextHint,
      })) {
        if (dict.has(hit.value)) continue;
        const reservationId = ref.hint.reservationIds?.[0] ?? null;
        register({
          id: accessSecretId(tenantId, `detected:${options.fingerprint(hit.value)}`),
          kind: hit.kind,
          origin: 'detected',
          externalRef: null,
          deviceId: null,
          reservationId,
          unitId: ref.hint.unitIds?.[0] ?? null,
          nodeId: ref.hint.nodeIds?.[0] ?? null,
          validFrom: hit.validFrom,
          validUntil: hit.validUntil,
          status: statusAt(hit.validFrom, hit.validUntil, options.snapshotAt),
          value: hit.value,
        });
      }
    });
  }

  // 4. Replace: structured fields by path, then every known value in every string ------------
  const scrubRecord = (ref: RecordRef, value: unknown): unknown =>
    mapStrings(value, (text, path) => {
      const { text: replaced, replaced: hits } = dict.replace(text, ref.hint);
      for (const h of hits) {
        placeholders += h.count;
        log.add(h.secretId, { table: ref.table, recordId: ref.recordId, path });
      }
      return replaced;
    });
  for (const ref of refs) ref.set(scrubRecord(ref, ref.value));

  // Access codes: the code field itself becomes the placeholder of its own vault row.
  const accessCodes = pack.smartLocks.accessCodes.map((c) => {
    const id = accessSecretId(tenantId, `access_code:${c.resourceId}`);
    placeholders += 1;
    log.add(id, { table: 'access_secrets', recordId: c.resourceId, path: '/code' });
    return { ...c, code: secretPlaceholder('access_code', id) };
  });
  out.smartLocks = { ...pack.smartLocks, devices, accessCodes };
  out.meta = mapStrings(pack.meta, (t) => dict.replace(t).text);

  return {
    pack: out as unknown as ArbioPack,
    vault: [...candidates.values()]
      .map((c) => ({ ...c, occurrences: log.of(c.id) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    placeholders,
  };
};
