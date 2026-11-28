import { randomBytes } from 'node:crypto';
import {
  type ActorRef,
  actorRefOf,
  type CreateFeedbackRequestSchema,
  DEFAULT_PAGE_LIMIT,
  type Feedback,
  type HistoricalConversationHit,
  type HistoricalResolutionHit,
  MAX_PAGE_LIMIT,
  type Page,
  type ProblemCategory,
  type RequestContext,
  type Resolution,
} from '@arbio-station/contracts';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { chainOf } from '../context/hierarchy.js';
import {
  audienceOf,
  type CaseAnchorResolver,
  EvidenceServiceError,
  noCaseAnchors,
  requireScopes,
  sourceAccessFilter,
  tsQueryText,
} from '../context/index.js';
import { contentHash, evidenceIdOf, sourceIdOf } from '../data/import/ids.js';
import { createSecretScrubber } from '../data/import/runtime-secrets.js';
import { forEachString } from '../data/import/scrub.js';
import { type AccessSecretCipher, placeholderPattern } from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import {
  conversations,
  conversationTurns,
  evidence,
  feedback,
  historicalResolutions,
  type SourceLineage,
  type StoredRedaction,
  sources,
  units,
} from '../db/evidence-schema.js';

/**
 * History / memory engine (W1; D-006, D-015, A-022). Staff-only reads (`history:read`), hybrid
 * ranking like the context engine (relation + full text + verified outcome + recency).
 * `recordResolution` and `recordFeedback` store experience and index it as evidence; they never
 * touch policy, approvals or authorization (A-023): nothing here writes events or policy rows.
 * Every free-text field they receive goes through the importer's secret pipeline
 * (`createSecretScrubber`, SEC-005) first: only the scrubbed text is stored, hashed, indexed or
 * returned, and found secrets are vaulted in the same transaction.
 */

export type CreateFeedbackInput = z.infer<typeof CreateFeedbackRequestSchema>;

export interface HistoryServiceDeps {
  readonly db: Db;
  /** Vault cipher (seals secrets found in recorded text, fingerprints known values). */
  readonly cipher: AccessSecretCipher;
  readonly now?: () => Date;
  /** Mints `fbk_` ids (default: random 32 hex). */
  readonly newFeedbackId?: () => string;
  /** Tenant-aware case resolver. Default `noCaseAnchors`: `similarToCaseId` fails closed. */
  readonly caseAnchors?: CaseAnchorResolver;
}

export interface ResolutionSearch {
  readonly q?: string;
  readonly similarToCaseId?: string;
  readonly category?: ProblemCategory;
  readonly propertyId?: string;
  readonly buildingId?: string;
  readonly unitId?: string;
  readonly deviceId?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
  readonly at?: Date;
}

export interface ConversationSearch {
  readonly q?: string;
  readonly reservationId?: string;
  readonly propertyId?: string;
  readonly unitId?: string;
  readonly guestId?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
  /** Reference time for source effective dates. Default: the service clock. */
  readonly at?: Date;
}

export interface RecordResolutionInput {
  readonly resolution: Resolution;
  readonly signature: {
    readonly category: ProblemCategory;
    readonly objectLabel: string | null;
    readonly symptom: string;
  };
  readonly scope: {
    readonly reservationId?: string | null;
    readonly unitId?: string | null;
    readonly buildingId?: string | null;
    readonly propertyId?: string | null;
    readonly deviceId?: string | null;
    readonly contactIds?: readonly string[];
  };
  /** Human-readable attempted actions (the Resolution carries only action ids). */
  readonly attemptedActions?: readonly string[];
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const encodeCursor = (offset: number) => `o${offset.toString(36)}`;
const decodeCursor = (cursor: string | null | undefined): number => {
  if (!cursor) return 0;
  const m = /^o([0-9a-z]{1,8})$/.exec(cursor);
  if (!m?.[1]) throw new EvidenceServiceError('cursor_invalid', 'invalid cursor');
  return Number.parseInt(m[1], 36);
};
const pageWindow = (o: { cursor?: string | null; limit?: number }) => ({
  offset: decodeCursor(o.cursor),
  limit: Math.min(Math.max(1, o.limit ?? DEFAULT_PAGE_LIMIT), MAX_PAGE_LIMIT),
});

const staffOnly = (ctx: RequestContext, scope: Parameters<typeof requireScopes>[1]) => {
  if (ctx.actor.kind === 'guest') throw new EvidenceServiceError('forbidden', 'staff only');
  requireScopes(ctx, scope);
};

/**
 * History reads: `history:read` admits the caller; what it may see is the same evidence audience
 * the context engine uses (restricted only with `evidence:read_restricted`, the agent only
 * ai_eligible sources), applied to the joined `sources` row by the shared `sourceAccessFilter`.
 */
const historyAudience = async (db: Db, ctx: RequestContext) => {
  staffOnly(ctx, ['history:read']);
  return audienceOf(db, ctx, 'history:read');
};

const lineage = (recordId: string, content: unknown): SourceLineage => ({
  sourceSystem: 'station',
  sourceFile: null,
  sourceRecordId: recordId,
  sourcePath: null,
  snapshotAt: null,
  importBatchId: null,
  contentSha256: contentHash(content).slice('sha256:'.length),
});

const tsQuery = (q: string | null): SQL | null =>
  q
    ? sql`(to_tsquery('simple', ${q}) || to_tsquery('english', ${q}) || to_tsquery('german', ${q}))`
    : null;

export const createHistoryService = (deps: HistoryServiceDeps) => {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const newFeedbackId = deps.newFeedbackId ?? (() => `fbk_${randomBytes(16).toString('hex')}`);
  const caseAnchors = deps.caseAnchors ?? noCaseAnchors;
  const scrubber = createSecretScrubber({ cipher: deps.cipher, now });

  /** Writes a staff-visible source + one evidence row for Station-made experience. */
  const indexAsEvidence = async (
    tx: Db,
    ctx: RequestContext,
    spec: {
      readonly recordTable: string;
      readonly recordId: string;
      readonly sourceType: 'resolution' | 'feedback';
      readonly title: string;
      readonly text: string;
      readonly at: Date;
      readonly anchors: readonly string[];
      readonly unitIds: readonly string[];
      readonly reservationId: string | null;
      readonly verifiedOutcome: boolean | null;
      readonly fields: readonly { label: string; value: string }[];
    },
  ): Promise<string> => {
    const sourceId = sourceIdOf(ctx.tenantId, spec.recordTable, spec.recordId);
    const content = {
      format: 'record' as const,
      fields: spec.fields.filter((f) => f.value.length > 0),
    };
    const hash = contentHash(content);
    const redactions: StoredRedaction[] = [];
    forEachString(content, (text, path) => {
      if (placeholderPattern().test(text)) redactions.push({ path, reason: 'secret' });
    });
    await tx
      .insert(sources)
      .values({
        tenantId: ctx.tenantId,
        id: sourceId,
        sourceType: spec.sourceType,
        system: 'station',
        externalRef: spec.recordId,
        title: clip(spec.title, 300),
        visibility: 'staff',
        aiEligible: true,
        version: 1,
        freshnessState: 'current',
        sourceTimestamp: spec.at,
        capturedAt: now(),
        contentHash: hash,
        recordTable: spec.recordTable,
        recordId: spec.recordId,
        reservationId: spec.reservationId,
        unitIds: [...spec.unitIds],
        anchorIds: [...spec.anchors],
        content,
        redactions,
        sourceLineage: lineage(spec.recordId, content),
      })
      .onConflictDoNothing();
    const excerpt = clip(spec.text, 4000);
    await tx
      .insert(evidence)
      .values({
        tenantId: ctx.tenantId,
        id: evidenceIdOf(ctx.tenantId, sourceId, ''),
        sourceId,
        sourceType: spec.sourceType,
        visibility: 'staff',
        aiEligible: true,
        freshnessState: 'current',
        title: clip(spec.title, 300),
        excerpt,
        startOffset: null,
        endOffset: null,
        path: null,
        sourceTimestamp: spec.at,
        capturedAt: now(),
        contentHash: contentHash({ excerpt, path: '' }),
        verifiedOutcome: spec.verifiedOutcome,
        authority: 1,
        reservationId: spec.reservationId,
        unitIds: [...spec.unitIds],
        anchorIds: [...spec.anchors],
        sourceLineage: lineage(spec.recordId, { excerpt }),
      })
      .onConflictDoNothing();
    return sourceId;
  };

  const resolutionHit = (
    r: typeof historicalResolutions.$inferSelect,
    score: number,
    reason: string,
  ): HistoricalResolutionHit => ({
    sourceId: r.sourceId as HistoricalResolutionHit['sourceId'],
    resolutionId: r.resolutionId,
    signature: {
      category: r.category as ProblemCategory,
      objectLabel: r.objectLabel ? clip(r.objectLabel, 200) : null,
      symptom: clip(r.symptom, 200),
    },
    propertyId: r.propertyId as HistoricalResolutionHit['propertyId'],
    unitId: r.unitId as HistoricalResolutionHit['unitId'],
    summary: clip(r.summary, 2000),
    attemptedActions: r.attemptedActions.map((a) => clip(a, 200)),
    outcome: r.outcome as HistoricalResolutionHit['outcome'],
    verified: r.verified,
    occurredAt: r.occurredAt.toISOString(),
    timeToResolveMinutes: r.timeToResolveMinutes,
    cost:
      r.costMinor !== null && r.costCurrency
        ? { amountMinor: r.costMinor, currency: r.costCurrency }
        : null,
    score: Math.round(score * 10_000) / 10_000,
    relevanceReason: clip(reason, 500),
  });

  return {
    /** Similar past resolutions (A-022): same unit/building/property, text, verified first. */
    searchResolutions: async (
      ctx: RequestContext,
      query: ResolutionSearch,
    ): Promise<Page<HistoricalResolutionHit>> => {
      const audience = await historyAudience(db, ctx);
      const { offset, limit } = pageWindow(query);
      let text = query.q ?? '';
      let unitId = query.unitId ?? null;
      let buildingId = query.buildingId ?? null;
      let propertyId = query.propertyId ?? null;
      if (query.similarToCaseId) {
        const a = await caseAnchors(ctx, query.similarToCaseId);
        if (!a) throw new EvidenceServiceError('not_found', 'case not found');
        text = [text, a.text].filter(Boolean).join(' ');
        unitId ??= a.unitIds?.[0] ?? null;
        buildingId ??= a.buildingIds?.[0] ?? null;
        propertyId ??= a.propertyIds?.[0] ?? null;
      }
      if (unitId) {
        const chain = await chainOf(db, ctx.tenantId, unitId);
        buildingId ??= chain[1] ?? null;
        propertyId ??= chain[2] ?? null;
      } else if (buildingId) {
        propertyId ??= (await chainOf(db, ctx.tenantId, buildingId))[1] ?? null;
      }
      const h = historicalResolutions;
      const tsq = tsQuery(tsQueryText(text));
      const textScore = tsq
        ? sql<number>`ts_rank_cd('{0.1,0.2,0.4,1.0}'::float4[], ${h.searchVector}, ${tsq}, 32)`
        : sql<number>`0`;
      const sameUnit = unitId ? sql<boolean>`(${h.unitId} = ${unitId})` : sql<boolean>`false`;
      const sameBuilding = buildingId
        ? sql<boolean>`(${h.buildingId} = ${buildingId})`
        : sql<boolean>`false`;
      const sameProperty = propertyId
        ? sql<boolean>`(${h.propertyId} = ${propertyId})`
        : sql<boolean>`false`;
      const sameDevice = query.deviceId
        ? sql<boolean>`(${h.deviceId} = ${query.deviceId})`
        : sql<boolean>`false`;
      const atDate = query.at ?? now();
      const at = atDate.toISOString();
      const score = sql<number>`(greatest(
          (case when ${sameUnit} or ${sameDevice} then 0.3 else 0 end),
          (case when ${sameBuilding} then 0.15 else 0 end),
          (case when ${sameProperty} then 0.1 else 0 end))
        + 0.8 * (${textScore})
        + (case when ${h.verified} then 0.2 else 0 end)
        + (case when ${h.outcome} = 'resolved' then 0.05 else 0 end)
        + 0.1 * exp(-greatest(0, extract(epoch from (${at}::timestamptz - ${h.occurredAt})) / 86400.0) / 180.0))`;
      const matches: SQL[] = [];
      if (tsq) matches.push(sql`${h.searchVector} @@ ${tsq}`);
      if (unitId || buildingId || propertyId || query.deviceId) {
        matches.push(sql`(${sameUnit} or ${sameBuilding} or ${sameProperty} or ${sameDevice})`);
      }
      const where: SQL[] = [
        sql`${h.tenantId} = ${ctx.tenantId}`,
        sourceAccessFilter(audience, atDate),
      ];
      if (query.category) where.push(sql`${h.category} = ${query.category}`);
      if (matches.length > 0) where.push(sql`(${sql.join(matches, sql` or `)})`);
      else if (!query.category) return { data: [], nextCursor: null };
      const rows = await db
        .select({
          row: h,
          score,
          textScore,
          sameUnit,
          sameBuilding,
          sameProperty,
        })
        .from(h)
        .innerJoin(sources, and(eq(sources.tenantId, h.tenantId), eq(sources.id, h.sourceId)))
        .where(and(...where))
        .orderBy(desc(score), asc(h.id))
        .limit(limit + 1)
        .offset(offset);
      return {
        data: rows.slice(0, limit).map((r) => {
          const reason = [
            r.sameUnit
              ? 'same unit'
              : r.sameBuilding
                ? 'same building'
                : r.sameProperty
                  ? 'same property'
                  : null,
            Number(r.textScore) > 0 ? 'similar wording' : null,
            r.row.verified ? 'verified outcome' : 'outcome not verified',
          ]
            .filter(Boolean)
            .join('; ');
          return resolutionHit(
            r.row,
            Number(r.score),
            reason.charAt(0).toUpperCase() + reason.slice(1),
          );
        }),
        nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null,
      };
    },

    /** Past conversations, ranked by their best-matching turn (scrubbed text only). */
    searchConversations: async (
      ctx: RequestContext,
      query: ConversationSearch,
    ): Promise<Page<HistoricalConversationHit>> => {
      const audience = await historyAudience(db, ctx);
      const { offset, limit } = pageWindow(query);
      const c = conversations;
      const t = conversationTurns;
      const tsq = tsQuery(tsQueryText(query.q ?? ''));
      const filters: SQL[] = [
        sql`${c.tenantId} = ${ctx.tenantId}`,
        sourceAccessFilter(audience, query.at ?? now()),
      ];
      if (query.reservationId) filters.push(sql`${c.reservationId} = ${query.reservationId}`);
      if (query.guestId) filters.push(sql`${c.guestId} = ${query.guestId}`);
      if (query.unitId) filters.push(sql`${c.unitId} = ${query.unitId}`);
      if (query.propertyId) filters.push(sql`${units.propertyId} = ${query.propertyId}`);
      if (tsq) filters.push(sql`${t.searchVector} @@ ${tsq}`);
      if (!tsq && !query.reservationId && !query.guestId && !query.unitId && !query.propertyId) {
        return { data: [], nextCursor: null };
      }
      const rank = tsq
        ? sql`ts_rank_cd('{0.1,0.2,0.4,1.0}'::float4[], ${t.searchVector}, ${tsq}, 32)`
        : sql`0`;
      const rows = await db
        .select({
          id: c.id,
          externalId: c.externalId,
          channel: c.channelDetail,
          reservationId: c.reservationId,
          propertyId: units.propertyId,
          unitName: units.name,
          startedAt: c.startedAt,
          lastTurnAt: c.lastTurnAt,
          turns: sql<number>`count(*)::int`,
          textScore: sql<number>`max(${rank})`,
          best: sql<string>`(array_agg(${t.textOriginal} order by ${rank} desc, ${t.ordinal} asc))[1]`,
          sourceId: sources.id,
        })
        .from(c)
        .innerJoin(t, and(eq(t.tenantId, c.tenantId), eq(t.conversationId, c.id)))
        .leftJoin(units, and(eq(units.tenantId, c.tenantId), eq(units.id, c.unitId)))
        .innerJoin(
          sources,
          and(
            eq(sources.tenantId, c.tenantId),
            eq(sources.recordTable, 'conversations'),
            eq(sources.recordId, c.externalId),
          ),
        )
        .where(and(...filters))
        .groupBy(
          c.id,
          c.externalId,
          c.channelDetail,
          c.reservationId,
          units.propertyId,
          units.name,
          c.startedAt,
          c.lastTurnAt,
          sources.id,
        )
        .orderBy(desc(sql`max(${rank})`), desc(c.lastTurnAt), asc(c.id))
        .limit(limit + 1)
        .offset(offset);
      return {
        data: rows.slice(0, limit).map((r) => {
          const score = Number(r.textScore) + (query.reservationId || query.guestId ? 0.3 : 0);
          return {
            sourceId: r.sourceId as HistoricalConversationHit['sourceId'],
            channel: r.channel ?? 'unknown',
            reservationId: r.reservationId as HistoricalConversationHit['reservationId'],
            propertyId: r.propertyId as HistoricalConversationHit['propertyId'],
            startedAt: iso(r.startedAt),
            summary: clip(
              `${r.turns} ${tsq ? 'matching ' : ''}message${r.turns === 1 ? '' : 's'} (${r.channel ?? 'unknown'}) about ${r.unitName ?? 'a stay'}, ${iso(r.startedAt)?.slice(0, 10) ?? '?'} to ${iso(r.lastTurnAt)?.slice(0, 10) ?? '?'}`,
              2000,
            ),
            excerpt: clip(r.best ?? '', 2000),
            score: Math.round(score * 10_000) / 10_000,
            relevanceReason: tsq ? 'Matches the search terms' : 'Same reservation / guest / unit',
          };
        }),
        nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null,
      };
    },

    /**
     * Stores a verified (or explicitly unverifiable) outcome as retrievable experience (D-006).
     * Idempotent per resolution id. Requires `cases:resolve`.
     */
    recordResolution: async (
      ctx: RequestContext,
      input: RecordResolutionInput,
    ): Promise<HistoricalResolutionHit> => {
      staffOnly(ctx, ['cases:resolve']);
      const r = input.resolution;
      if (r.tenantId !== ctx.tenantId)
        throw new EvidenceServiceError('forbidden', 'tenant mismatch');
      const existing = await db
        .select()
        .from(historicalResolutions)
        .where(
          and(
            eq(historicalResolutions.tenantId, ctx.tenantId),
            eq(historicalResolutions.resolutionId, r.id),
          ),
        );
      if (existing[0]) return resolutionHit(existing[0], 1, 'Recorded resolution');

      const s = input.scope;
      const chain = s.unitId
        ? await chainOf(db, ctx.tenantId, s.unitId)
        : s.buildingId
          ? await chainOf(db, ctx.tenantId, s.buildingId)
          : s.propertyId
            ? await chainOf(db, ctx.tenantId, s.propertyId)
            : [];
      const unitId = s.unitId ?? null;
      const buildingId = s.buildingId ?? (unitId ? (chain[1] ?? null) : null);
      const propertyId = s.propertyId ?? chain.find((id) => id.startsWith('prp-')) ?? null;
      const verified = r.verdict === 'resolved' && r.method !== 'human_override';
      const outcome =
        r.verdict === 'resolved'
          ? 'resolved'
          : r.verdict === 'not_resolved'
            ? 'not_resolved'
            : 'unknown';
      const rawAttempted = [...(input.attemptedActions ?? r.actionIds.map((a) => `action ${a}`))];
      const occurredAt = new Date(r.verifiedAt);
      const anchors = [
        ...new Set(
          [s.reservationId, ...chain, s.deviceId, ...(s.contactIds ?? [])].filter(
            (x): x is string => typeof x === 'string' && x.length > 0,
          ),
        ),
      ];
      const stored = await db.transaction(async (tx) => {
        // SEC-005: scrub every free-text field before it is stored, hashed or indexed.
        const { fields: clean } = await scrubber.scrub(
          tx,
          ctx.tenantId,
          {
            table: 'historical_resolutions',
            recordId: r.id,
            reservationId: s.reservationId ?? null,
            unitId,
            nodeIds: chain,
          },
          {
            summary: r.summary,
            symptom: input.signature.symptom,
            objectLabel: input.signature.objectLabel ?? '',
            ...Object.fromEntries(rawAttempted.map((a, i) => [`attemptedActions/${i}`, a])),
          } as Record<string, string>,
        );
        const summary = clean.summary ?? '';
        const symptom = clean.symptom ?? '';
        const objectLabel = input.signature.objectLabel === null ? null : (clean.objectLabel ?? '');
        const attempted = rawAttempted.map((_, i) => clean[`attemptedActions/${i}`] ?? '');
        const category = input.signature.category;
        const sourceId = await indexAsEvidence(tx, ctx, {
          recordTable: 'historical_resolutions',
          recordId: r.id,
          sourceType: 'resolution',
          title: `Resolved: ${symptom}`,
          text: `${symptom}. ${summary}`,
          at: occurredAt,
          anchors,
          unitIds: unitId ? [unitId] : [],
          reservationId: s.reservationId ?? null,
          verifiedOutcome: verified,
          fields: [
            { label: 'Problem', value: `${category} · ${objectLabel ?? 'unknown'}` },
            { label: 'Symptom', value: symptom },
            { label: 'Verdict', value: `${r.verdict} (${r.method})` },
            { label: 'Summary', value: summary },
            { label: 'Attempted', value: attempted.join('\n') },
          ],
        });
        const [row] = await tx
          .insert(historicalResolutions)
          .values({
            tenantId: ctx.tenantId,
            id: r.id,
            resolutionId: r.id,
            caseId: r.caseId,
            problemId: r.problemId,
            category,
            objectLabel,
            symptom,
            problemSignature: `${category}:${objectLabel ?? 'unknown'}:${symptom}`,
            summary,
            outcome,
            verified,
            verificationMethod: r.method,
            attemptedActions: attempted,
            attemptedActionsText: attempted.join(' '),
            occurredAt,
            timeToResolveMinutes: r.timeToResolveMinutes,
            costMinor: r.cost?.amountMinor ?? null,
            costCurrency: r.cost?.currency ?? null,
            reservationId: s.reservationId ?? null,
            unitId,
            buildingId,
            propertyId,
            deviceId: s.deviceId ?? null,
            contactIds: [...(s.contactIds ?? [])],
            workOrderId: null,
            sourceId,
            // Hash of the stored (scrubbed) content only, never of the raw input.
            sourceLineage: lineage(r.id, {
              id: r.id,
              verdict: r.verdict,
              method: r.method,
              verifiedAt: r.verifiedAt,
              category,
              objectLabel,
              symptom,
              summary,
              attempted,
            }),
          })
          .onConflictDoNothing()
          .returning();
        return (
          row ??
          (
            await tx
              .select()
              .from(historicalResolutions)
              .where(
                and(
                  eq(historicalResolutions.tenantId, ctx.tenantId),
                  eq(historicalResolutions.id, r.id),
                ),
              )
          )[0]
        );
      });
      if (!stored) throw new EvidenceServiceError('conflict', 'resolution not stored');
      return resolutionHit(stored, 1, 'Recorded resolution');
    },

    /**
     * "Correct Station" (S-012, D-015): structured feedback, retrievable as experience. It does
     * not change any policy, approval rule or tool permission (A-023).
     */
    recordFeedback: async (ctx: RequestContext, input: CreateFeedbackInput): Promise<Feedback> => {
      staffOnly(ctx, ['feedback:write']);
      const id = newFeedbackId();
      const createdBy: ActorRef = actorRefOf(ctx.actor);
      const createdAt = now();
      const stored = await db.transaction(async (tx) => {
        // SEC-005: scrub every free-text field before it is stored, hashed or indexed.
        const { fields: clean } = await scrubber.scrub(
          tx,
          ctx.tenantId,
          { table: 'feedback', recordId: id },
          {
            originalRecommendation: input.originalRecommendation ?? '',
            correction: input.correction,
            rationale: input.rationale,
          },
        );
        const originalRecommendation =
          input.originalRecommendation === undefined || input.originalRecommendation === null
            ? null
            : clean.originalRecommendation;
        const { correction, rationale } = clean;
        const sourceId = await indexAsEvidence(tx, ctx, {
          recordTable: 'feedback',
          recordId: id,
          sourceType: 'feedback',
          title: `Correction (${input.category.replace(/_/g, ' ')}) on ${input.target.kind}`,
          text: `${correction}\nWhy: ${rationale}`,
          at: createdAt,
          anchors: [],
          unitIds: [],
          reservationId: null,
          verifiedOutcome: null,
          fields: [
            { label: 'Target', value: `${input.target.kind} ${input.target.id}` },
            { label: 'Category', value: input.category },
            { label: 'Original recommendation', value: originalRecommendation ?? '' },
            { label: 'Correction', value: correction },
            { label: 'Rationale', value: rationale },
          ],
        });
        const values = {
          caseId: input.caseId ?? null,
          runId: input.runId ?? null,
          targetKind: input.target.kind,
          targetId: input.target.id,
          category: input.category,
          originalRecommendation,
          correction,
          rationale,
        };
        await tx.insert(feedback).values({
          tenantId: ctx.tenantId,
          id,
          ...values,
          createdBy: createdBy as unknown as Record<string, unknown>,
          laterOutcome: null,
          sourceId,
          createdAt,
          sourceLineage: lineage(id, values),
        });
        return values;
      });
      return {
        id: id as Feedback['id'],
        tenantId: ctx.tenantId,
        caseId: stored.caseId as Feedback['caseId'],
        runId: stored.runId as Feedback['runId'],
        target: input.target,
        category: input.category,
        originalRecommendation: stored.originalRecommendation,
        correction: stored.correction,
        rationale: stored.rationale,
        createdBy,
        createdAt: createdAt.toISOString(),
        laterOutcome: null,
      };
    },

    /** Feedback on a case / run (newest first). */
    listFeedback: async (
      ctx: RequestContext,
      query: {
        readonly caseId?: string;
        readonly runId?: string;
        readonly cursor?: string | null;
        readonly limit?: number;
      },
    ): Promise<Page<Feedback>> => {
      staffOnly(ctx, ['feedback:read']);
      const { offset, limit } = pageWindow(query);
      const where: SQL[] = [sql`${feedback.tenantId} = ${ctx.tenantId}`];
      if (query.caseId) where.push(sql`${feedback.caseId} = ${query.caseId}`);
      if (query.runId) where.push(sql`${feedback.runId} = ${query.runId}`);
      const rows = await db
        .select()
        .from(feedback)
        .where(and(...where))
        .orderBy(desc(feedback.createdAt), asc(feedback.id))
        .limit(limit + 1)
        .offset(offset);
      return {
        data: rows.slice(0, limit).map((f) => ({
          id: f.id as Feedback['id'],
          tenantId: f.tenantId as Feedback['tenantId'],
          caseId: f.caseId as Feedback['caseId'],
          runId: f.runId as Feedback['runId'],
          target: { kind: f.targetKind as Feedback['target']['kind'], id: f.targetId },
          category: f.category as Feedback['category'],
          originalRecommendation: f.originalRecommendation,
          correction: f.correction,
          rationale: f.rationale,
          createdBy: f.createdBy as unknown as ActorRef,
          createdAt: f.createdAt.toISOString(),
          laterOutcome: f.laterOutcome as Feedback['laterOutcome'],
        })),
        nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null,
      };
    },
  };
};

export type HistoryService = ReturnType<typeof createHistoryService>;
