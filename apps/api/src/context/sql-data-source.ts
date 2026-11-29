import type { RequestContext } from '@arbio-station/contracts';
import {
  type ArbioDataSource,
  type CoreConfig,
  createArbioDataSource,
  defaultConfig,
} from '@arbio-station/tickets';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { ArbioPack } from '../data/import/pack-types.js';
import { forEachString, mapStrings } from '../data/import/scrub.js';
import {
  type AccessSecretCipher,
  rehydratePlaceholders,
  revealAccessSecrets,
  secretIdsIn,
} from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import {
  accessSecrets,
  contacts,
  conversations,
  conversationTurns,
  devices,
  emails,
  evalSituations,
  importRuns,
  knowledgeArticles,
  properties,
  reservations,
  units,
  workOrders,
} from '../db/evidence-schema.js';

/**
 * `ArbioDataSource` (packages/tickets/src/data/source.ts) on the SQL evidence tables, so the
 * existing Station can switch from the JSON pack (the JSON implementation stays; switching is
 * wired later). The port is synchronous, so this loads one tenant's records once (ordered as in
 * the pack) and serves them through the same in-memory indexes the core already uses; hierarchy
 * resolution, house-rule merging and check-in-step inheritance are therefore identical.
 *
 * Secrets: by default every access code, door/keybox code and wifi password is the placeholder
 * `⟦secret:<kind>:<sec_id>⟧` (SEC-005), so nothing loaded here can leak a code. Legacy callers
 * that still need plaintext (today's backup-code flow in station.ts) pass `reveal`; values are
 * then read through the audited vault reader, one `access_secret_reads` row per secret.
 */

export interface SqlDataSourceOptions {
  readonly tenantId: string;
  readonly config?: CoreConfig;
  /** Legacy compatibility only: rehydrate placeholders with plaintext (audited reads). */
  readonly reveal?: {
    readonly cipher: AccessSecretCipher;
    readonly ctx: RequestContext;
    readonly purpose: string;
  };
}

export class SqlDataSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SqlDataSourceError';
  }
}

type Rec = Record<string, unknown>;
const records = (rows: readonly { packRecord: Rec | null }[]): Rec[] =>
  rows.map((r) => r.packRecord).filter((r): r is Rec => r !== null);

/** Rebuilds the (scrubbed) pack of a tenant from the evidence tables. */
export const loadPackFromSql = async (db: Db, tenantId: string): Promise<ArbioPack> => {
  const t = (table: { tenantId: unknown }) => eq(table.tenantId as never, tenantId);
  const [run] = await db
    .select({ meta: importRuns.meta })
    .from(importRuns)
    .where(t(importRuns))
    .orderBy(desc(importRuns.snapshotAt), desc(importRuns.createdAt))
    .limit(1);
  if (!run) throw new SqlDataSourceError(`no imported data for tenant ${tenantId}`);

  const [layers, unitRows, reservationRows, conversationRows, turnRows, knowledge, people, jobs] =
    await Promise.all([
      db
        .select({ packRecord: properties.packRecord })
        .from(properties)
        .where(t(properties))
        .orderBy(asc(properties.ordinal)),
      db
        .select({ packRecord: units.packRecord })
        .from(units)
        .where(t(units))
        .orderBy(asc(units.ordinal)),
      db
        .select({ packRecord: reservations.packRecord, guestPii: reservations.guestPii })
        .from(reservations)
        .where(t(reservations))
        .orderBy(asc(reservations.ordinal)),
      db
        .select({ id: conversations.id, packRecord: conversations.packRecord })
        .from(conversations)
        .where(t(conversations))
        .orderBy(asc(conversations.ordinal)),
      db
        .select({
          conversationId: conversationTurns.conversationId,
          packRecord: conversationTurns.packRecord,
        })
        .from(conversationTurns)
        .where(and(t(conversationTurns), eq(conversationTurns.revision, 1)))
        .orderBy(asc(conversationTurns.conversationId), asc(conversationTurns.ordinal)),
      db
        .select({ packRecord: knowledgeArticles.packRecord })
        .from(knowledgeArticles)
        .where(t(knowledgeArticles))
        .orderBy(asc(knowledgeArticles.ordinal)),
      db
        .select({ packRecord: contacts.packRecord })
        .from(contacts)
        .where(and(t(contacts), eq(contacts.origin, 'people')))
        .orderBy(asc(contacts.ordinal)),
      db
        .select({ packRecord: workOrders.packRecord })
        .from(workOrders)
        .where(t(workOrders))
        .orderBy(asc(workOrders.ordinal)),
    ]);
  const [deviceRows, codeRows, emailRows, situationRows] = await Promise.all([
    db
      .select({ packRecord: devices.packRecord })
      .from(devices)
      .where(t(devices))
      .orderBy(asc(devices.ordinal)),
    db
      .select({ packRecord: accessSecrets.packRecord })
      .from(accessSecrets)
      .where(
        and(
          t(accessSecrets),
          eq(accessSecrets.kind, 'access_code'),
          eq(accessSecrets.origin, 'structured'),
        ),
      )
      .orderBy(asc(accessSecrets.ordinal)),
    db
      .select({ packRecord: emails.packRecord })
      .from(emails)
      .where(t(emails))
      .orderBy(asc(emails.ordinal)),
    db
      .select({ packRecord: evalSituations.packRecord })
      .from(evalSituations)
      .where(t(evalSituations))
      .orderBy(asc(evalSituations.ordinal)),
  ]);

  const messagesOf = new Map<string, Rec[]>();
  for (const turn of turnRows) {
    if (!turn.packRecord) continue;
    messagesOf.set(turn.conversationId, [
      ...(messagesOf.get(turn.conversationId) ?? []),
      turn.packRecord,
    ]);
  }
  const pack = {
    meta: run.meta,
    propertyLayers: records(layers),
    units: records(unitRows),
    reservations: reservationRows.flatMap((r) =>
      r.packRecord
        ? [{ ...r.packRecord, guest: { ...(r.packRecord.guest as Rec), ...(r.guestPii ?? {}) } }]
        : [],
    ),
    conversations: conversationRows.flatMap((c) =>
      c.packRecord ? [{ ...c.packRecord, messages: messagesOf.get(c.id) ?? [] }] : [],
    ),
    knowledge: records(knowledge),
    people: records(people),
    jobs: records(jobs),
    smartLocks: { devices: records(deviceRows), accessCodes: records(codeRows) },
    emails: records(emailRows),
    situations: records(situationRows),
  };
  return pack as unknown as ArbioPack;
};

/** Replaces every placeholder in the pack with its plaintext via the audited vault reader. */
const rehydratePack = async (
  db: Db,
  pack: ArbioPack,
  reveal: NonNullable<SqlDataSourceOptions['reveal']>,
): Promise<ArbioPack> => {
  const ids = new Set<string>();
  forEachString(pack, (text) => {
    for (const id of secretIdsIn(text)) ids.add(id);
  });
  const revealed = await revealAccessSecrets(
    db,
    reveal.cipher,
    reveal.ctx,
    [...ids].sort(),
    reveal.purpose,
  );
  const values = new Map(revealed.map((r) => [r.id, r.value]));
  return mapStrings(pack, (text) =>
    text.includes('⟦secret:') ? rehydratePlaceholders(text, values) : text,
  );
};

/** Loads the tenant's data into an `ArbioDataSource` (see module comment for secrets). */
export const loadSqlArbioDataSource = async (
  db: Db,
  options: SqlDataSourceOptions,
): Promise<ArbioDataSource> => {
  const scrubbed = await loadPackFromSql(db, options.tenantId);
  const pack = options.reveal ? await rehydratePack(db, scrubbed, options.reveal) : scrubbed;
  return createArbioDataSource(pack, options.config ?? defaultConfig);
};
