import { randomBytes } from 'node:crypto';
import {
  type ActorRef,
  actorRefOf,
  type Evidence,
  type EvidenceItem,
  type EvidenceLink,
  type EvidenceSource,
  MAX_PAGE_LIMIT,
  type Page,
  type RequestContext,
  type SourceType,
  type Visibility,
} from '@arbio-station/contracts';
import { and, asc, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  devices,
  evidence,
  evidenceLinks,
  properties,
  reservations,
  sources,
  units,
} from '../db/evidence-schema.js';
import { ticketTree } from '../db/schema.js';
import {
  type Audience,
  audienceOf,
  sourceAccessFilter,
  sourceExpired,
  textArray,
  visibilityFilter,
} from './audience.js';
import { EvidenceServiceError } from './errors.js';
import { offsetPage, pageWindow } from './paging.js';
import { matchedTerms, tsQueryText } from './text-query.js';

/**
 * Context engine service (W1; D-005, D-007, D-008, D-010, D-011, D-013). Framework-agnostic:
 * every function takes the RequestContext and returns contract types; visibility is applied in
 * SQL before rows leave the database, so nothing above this layer can receive evidence the
 * actor may not see.
 *
 * Hybrid ranking of one evidence row:
 *   score = (relational + 0.8 · text + recency + verified + pinned) · authority · freshness
 *   relational: strongest matched anchor tier + 0.1 · the other matched tiers (same reservation
 *               0.35, unit/device/equipment 0.25, guest 0.20, building 0.15, property 0.10,
 *               vendor/contact 0.10, city 0.03); query anchors are expanded up the hierarchy
 *               (reservation → unit → building → property → city; device → served units), and
 *               so are evidence anchors at import time. With a text query, related records
 *               that match none of its terms are damped ×0.6, and with anchors, text matches
 *               unrelated to them count half.
 *   text:       ts_rank_cd over the weighted search_vector (A=1, B=.4, C=.2, D=.1), normalised
 *               to [0, 1) (simple + english + german configs; OR of the query terms plus a small
 *               EN↔DE glossary).
 *   recency:    0.25 · e^(−|age_days| / 30) relative to `at` (0 for undated records).
 *   verified:   +0.1 for evidence of a verified outcome (resolutions).
 *   pinned:     +1.0 for evidence explicitly linked to the case (evidence_links).
 *   authority:  source authority (D-010), e.g. 0.5 for automated check-in templates.
 *   freshness:  ×0.5 for stale_suspected sources and sources past their effective_until (D-012,
 *               flagged in the reason); superseded or not-yet-effective ones are excluded by
 *               `sourceAccessFilter`, the source predicate shared with history search.
 */

export interface Anchors {
  readonly reservationIds?: readonly string[];
  readonly unitIds?: readonly string[];
  readonly buildingIds?: readonly string[];
  readonly propertyIds?: readonly string[];
  readonly cityIds?: readonly string[];
  readonly deviceIds?: readonly string[];
  readonly equipmentIds?: readonly string[];
  readonly contactIds?: readonly string[];
  readonly guestIds?: readonly string[];
}

export type EvidenceKind = EvidenceItem['kind'];

export interface RetrievalQuery {
  /** Model-bound retrieval must exclude sources opted out of AI. */
  readonly aiEligibleOnly?: boolean;
  readonly text?: string | null;
  readonly anchors?: Anchors;
  readonly kinds?: readonly EvidenceKind[];
  readonly sourceTypes?: readonly SourceType[];
  /** Reference time for recency. Default: the service clock. */
  readonly at?: Date;
  /** Max results (default 20, max 200). */
  readonly limit?: number;
  /** Max evidence rows per source (default 2) so one long thread does not fill the list. */
  readonly perSource?: number;
}

export interface RetrievalSignals {
  readonly sameReservation: boolean;
  readonly sameUnit: boolean;
  readonly sameGuest: boolean;
  readonly sameBuilding: boolean;
  readonly sameProperty: boolean;
  readonly sameContact: boolean;
  readonly sameCity: boolean;
  readonly textScore: number;
  readonly matchedTerms: readonly string[];
  readonly pinned: boolean;
  readonly freshnessState: 'current' | 'stale_suspected' | 'superseded';
}

export interface RetrievalHit {
  readonly item: EvidenceItem;
  readonly evidence: Evidence;
  readonly signals: RetrievalSignals;
}

export interface CaseAnchors extends Anchors {
  readonly text: string | null;
}

/** Resolves a case to the records it is about (case state is owned by the cases module). */
export type CaseAnchorResolver = (
  ctx: RequestContext,
  caseId: string,
) => Promise<CaseAnchors | null>;

/** Of the given case ids, those the actor may know about (owned by the cases module). */
export type CaseAuthorizer = (
  ctx: RequestContext,
  caseIds: readonly string[],
) => Promise<readonly string[]>;

export interface ContextServiceDeps {
  readonly db: Db;
  readonly now?: () => Date;
  /** Tenant-aware case → anchors resolver. Default `noCaseAnchors`: case searches fail closed. */
  readonly caseAnchors?: CaseAnchorResolver;
  /**
   * Tenant- and actor-aware case authorization for `getSource().linkedCaseIds`. Without it a
   * guest gets no case ids at all; other principals get the cases linked through evidence they
   * may see themselves.
   */
  readonly authorizedCaseIds?: CaseAuthorizer;
}

export interface RankTarget {
  readonly caseId?: string;
  readonly query?: RetrievalQuery;
}

export interface PageOptions {
  readonly cursor?: string | null;
  readonly limit?: number;
}

export interface LinkEvidenceInput {
  readonly evidenceId: string;
  readonly target: EvidenceLink['target'];
  readonly relation: EvidenceLink['relation'];
  readonly relevanceReason: string;
  readonly score?: number | null;
  readonly rank?: number | null;
  readonly retrieval?: Partial<EvidenceLink['retrieval']>;
}

const KIND_SOURCE_TYPES: Record<Exclude<EvidenceKind, 'other'>, readonly SourceType[]> = {
  conversation: ['conversation', 'message'],
  contact: ['contact'],
  repair: ['repair_job', 'cleaning_job'],
  incident: ['incident'],
  resolution: ['resolution'],
  policy: ['policy'],
  knowledge: ['knowledge_article'],
};

export const kindOfSourceType = (t: string): EvidenceKind => {
  for (const [kind, types] of Object.entries(KIND_SOURCE_TYPES)) {
    if ((types as readonly string[]).includes(t)) return kind as EvidenceKind;
  }
  return 'other';
};

const TIERS = {
  reservation: 0.35,
  unit: 0.25,
  guest: 0.2,
  building: 0.15,
  property: 0.1,
  contact: 0.1,
  city: 0.03,
} as const;
type Tier = keyof typeof TIERS;

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const uniq = (ids: readonly (string | null | undefined)[]) => [
  ...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0)),
];

/**
 * Default when no case resolver is injected: every case-based search fails closed (`not_found`),
 * so nothing global is ever consulted for a tenant.
 */
export const noCaseAnchors: CaseAnchorResolver = async () => null;

/**
 * Bounded single-tenant adapter over the legacy ticket_tree projection (until the cases module
 * exposes tenant-scoped case refs). ticket_tree has no tenant column, so the adapter is bound
 * explicitly to the ONE tenant whose legacy store it is: any other `ctx.tenantId` gets `null`
 * before a query runs. It then verifies ownership: only refs that exist in `ctx.tenantId`
 * (reservations, units, property nodes) are returned, and a case none of whose refs belong to the
 * tenant resolves to `null` (no title, no refs, no existence signal).
 */
export const legacyTicketTreeAnchors =
  (db: Db, bound: { readonly tenantId: string }): CaseAnchorResolver =>
  async (ctx, caseId) => {
    if (ctx.tenantId !== bound.tenantId) return null;
    const [row] = await db
      .select({ snapshot: ticketTree.snapshot, title: ticketTree.title })
      .from(ticketTree)
      .where(eq(ticketTree.ticketId, caseId));
    if (!row) return null;
    const snap = (row.snapshot ?? {}) as {
      refs?: {
        reservationIds?: string[];
        unitIds?: string[];
        buildingId?: string | null;
        propertyId?: string | null;
      };
      category?: string;
    };
    const refs = snap.refs ?? {};
    const reservationIds = uniq(refs.reservationIds ?? []);
    const unitIds = uniq(refs.unitIds ?? []);
    const nodeIds = uniq([refs.buildingId, refs.propertyId]);
    const [ownReservations, ownUnits, ownNodes] = await Promise.all([
      reservationIds.length > 0
        ? db
            .select({ id: reservations.id })
            .from(reservations)
            .where(
              and(
                eq(reservations.tenantId, ctx.tenantId),
                inArray(reservations.id, reservationIds),
              ),
            )
        : [],
      unitIds.length > 0
        ? db
            .select({ id: units.id })
            .from(units)
            .where(and(eq(units.tenantId, ctx.tenantId), inArray(units.id, unitIds)))
        : [],
      nodeIds.length > 0
        ? db
            .select({ id: properties.id })
            .from(properties)
            .where(and(eq(properties.tenantId, ctx.tenantId), inArray(properties.id, nodeIds)))
        : [],
    ]);
    const owned = new Set([...ownReservations, ...ownUnits, ...ownNodes].map((r) => r.id));
    if (owned.size === 0) return null;
    const keep = (ids: readonly (string | null | undefined)[]) =>
      uniq(ids).filter((id) => owned.has(id));
    return {
      reservationIds: keep(reservationIds),
      unitIds: keep(unitIds),
      buildingIds: keep([refs.buildingId]),
      propertyIds: keep([refs.propertyId]),
      text: [row.title, snap.category?.replace(/_/g, ' ')].filter(Boolean).join(' '),
    };
  };

export const createContextService = (deps: ContextServiceDeps) => {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const caseAnchors = deps.caseAnchors ?? noCaseAnchors;

  /** Expands query anchors up the hierarchy into ranking tiers. */
  const expandAnchors = async (tenantId: string, a: Anchors): Promise<Record<Tier, string[]>> => {
    const tiers: Record<Tier, string[]> = {
      reservation: [...(a.reservationIds ?? [])],
      unit: [...(a.unitIds ?? []), ...(a.deviceIds ?? []), ...(a.equipmentIds ?? [])],
      guest: [...(a.guestIds ?? [])],
      building: [...(a.buildingIds ?? [])],
      property: [...(a.propertyIds ?? [])],
      contact: [...(a.contactIds ?? [])],
      city: [...(a.cityIds ?? [])],
    };
    if (tiers.reservation.length > 0) {
      const rows = await db
        .select({ unitId: reservations.unitId, guestId: reservations.guestId })
        .from(reservations)
        .where(
          and(eq(reservations.tenantId, tenantId), inArray(reservations.id, tiers.reservation)),
        );
      for (const r of rows) {
        tiers.unit.push(r.unitId);
        if (r.guestId) tiers.guest.push(r.guestId);
      }
    }
    if ((a.deviceIds ?? []).length > 0) {
      const rows = await db
        .select({ served: devices.servedUnitIds })
        .from(devices)
        .where(and(eq(devices.tenantId, tenantId), inArray(devices.id, [...(a.deviceIds ?? [])])));
      for (const r of rows) tiers.unit.push(...r.served);
    }
    const unitIds = uniq(tiers.unit.filter((id) => id.startsWith('unt-')));
    if (unitIds.length > 0) {
      const rows = await db
        .select({ b: units.buildingId, p: units.propertyId, c: units.cityId })
        .from(units)
        .where(and(eq(units.tenantId, tenantId), inArray(units.id, unitIds)));
      for (const r of rows) {
        tiers.building.push(r.b);
        tiers.property.push(r.p);
        tiers.city.push(r.c);
      }
    }
    let frontier = uniq([...tiers.building, ...tiers.property]);
    const seen = new Set(frontier);
    while (frontier.length > 0) {
      const rows = await db
        .select({ parentId: properties.parentId })
        .from(properties)
        .where(and(eq(properties.tenantId, tenantId), inArray(properties.id, frontier)));
      const parentIds = uniq(rows.map((r) => r.parentId)).filter((id) => !seen.has(id));
      if (parentIds.length === 0) break;
      const parents = await db
        .select({ id: properties.id, layer: properties.layer })
        .from(properties)
        .where(and(eq(properties.tenantId, tenantId), inArray(properties.id, parentIds)));
      for (const p of parents) {
        seen.add(p.id);
        (p.layer === 'city' ? tiers.city : tiers.property).push(p.id);
      }
      frontier = parents.map((p) => p.id);
    }
    return Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, uniq(v)])) as Record<
      Tier,
      string[]
    >;
  };

  const anchorNameWords = async (
    tenantId: string,
    tiers: Record<Tier, string[]>,
  ): Promise<string[]> => {
    const unitIds = tiers.unit.filter((id) => id.startsWith('unt-'));
    const nodeIds = [...tiers.building, ...tiers.property];
    const names = [
      ...(unitIds.length > 0
        ? await db
            .select({ name: units.name })
            .from(units)
            .where(and(eq(units.tenantId, tenantId), inArray(units.id, unitIds)))
        : []),
      ...(nodeIds.length > 0
        ? await db
            .select({ name: properties.name })
            .from(properties)
            .where(and(eq(properties.tenantId, tenantId), inArray(properties.id, nodeIds)))
        : []),
    ];
    return uniq(names.flatMap((n) => n.name.toLowerCase().split(/[^\p{L}\p{N}]+/u)));
  };

  const toEvidence = (r: EvidenceRowLite): Evidence => ({
    id: r.id as Evidence['id'],
    tenantId: r.tenantId as Evidence['tenantId'],
    sourceId: r.sourceId as Evidence['sourceId'],
    sourceType: r.sourceType as SourceType,
    visibility: r.visibility as Visibility,
    excerpt: {
      text: clip(r.excerpt, 4000),
      startOffset: r.startOffset,
      endOffset: r.endOffset,
      path: r.path,
    },
    sourceTimestamp: iso(r.sourceTimestamp),
    capturedAt: r.capturedAt.toISOString(),
    contentHash: r.contentHash,
  });

  const reasonOf = (s: RetrievalSignals, pinnedReason: string | undefined): string => {
    const parts: string[] = [];
    if (s.pinned) parts.push(pinnedReason ?? 'Linked to the case');
    if (s.sameReservation) parts.push('same reservation');
    else if (s.sameGuest) parts.push('same guest, earlier stay');
    if (s.sameUnit) parts.push('same unit');
    else if (s.sameBuilding) parts.push('same building');
    else if (s.sameProperty) parts.push('same property');
    else if (s.sameCity) parts.push('same city');
    if (s.sameContact) parts.push('same vendor/contact');
    if (s.matchedTerms.length > 0) parts.push(`mentions ${s.matchedTerms.slice(0, 5).join(', ')}`);
    if (s.freshnessState === 'stale_suspected')
      parts.push('possibly outdated (newer information exists)');
    const text = parts.length > 0 ? parts.join('; ') : 'related record';
    return clip(text.charAt(0).toUpperCase() + text.slice(1), 500);
  };

  /** Ranked, visibility-filtered evidence for a query (anchors and/or text). */
  const retrieveWith = async (
    ctx: RequestContext,
    audience: Audience,
    query: RetrievalQuery,
    window: { offset: number; limit: number },
    pinned: ReadonlyMap<string, string> = new Map(),
  ): Promise<{ hits: RetrievalHit[]; more: boolean }> => {
    const rawTiers = await expandAnchors(ctx.tenantId, query.anchors ?? {});
    const explicitAnchors = uniq(Object.values(rawTiers).flat());
    const guestDefaultTiers =
      audience.guest && explicitAnchors.length === 0
        ? await expandAnchors(ctx.tenantId, { reservationIds: [audience.guest.reservationId] })
        : null;
    const tiers = guestDefaultTiers ?? rawTiers;
    // Words of the anchored unit/property names ("Kanalblick Work and Stay") would match every
    // record of that unit; the relation already covers them, so they are not search terms.
    const nameWords = await anchorNameWords(ctx.tenantId, tiers);
    const q = tsQueryText(query.text ?? '', nameWords);
    const tsq = q
      ? sql`(to_tsquery('simple', ${q}) || to_tsquery('english', ${q}) || to_tsquery('german', ${q}))`
      : null;
    const allAnchors =
      explicitAnchors.length > 0
        ? explicitAnchors
        : !tsq && pinned.size === 0 && guestDefaultTiers
          ? uniq(Object.values(guestDefaultTiers).flat())
          : [];
    const tierHit = (tier: Tier) =>
      tiers[tier].length > 0
        ? sql<boolean>`(${evidence.anchorIds} && ${textArray(tiers[tier])})`
        : sql<boolean>`false`;
    const tierScores = (Object.keys(TIERS) as Tier[]).map(
      (t) => sql`(case when ${tierHit(t)} then ${TIERS[t]}::float8 else 0.0::float8 end)`,
    );
    const best = sql`greatest(${sql.join(tierScores, sql`, `)})`;
    const sum = sql.join(tierScores, sql` + `);
    const text = tsq
      ? sql<number>`ts_rank_cd('{0.1,0.2,0.4,1.0}'::float4[], ${evidence.searchVector}, ${tsq}, 32)`
      : sql<number>`0`;
    // Strongest relation counts fully, further (implied) relations a little; with a text query,
    // related records that mention none of its terms are damped (routine records sink).
    const relational = tsq
      ? sql`((${best}) + 0.1 * ((${sum}) - (${best}))) * (case when (${text}) > 0 then 1.0 else 0.6 end)`
      : sql`((${best}) + 0.1 * ((${sum}) - (${best})))`;
    const atDate = query.at ?? now();
    const at = atDate.toISOString();
    const expired = sourceExpired(atDate);
    // Timeless records (unit facts, FAQs) get no recency credit; recent and upcoming events do.
    const recency = sql`(case when ${evidence.sourceTimestamp} is null then 0 else 0.25 * exp(-abs(extract(epoch from (${at}::timestamptz - ${evidence.sourceTimestamp}))) / 86400.0 / 30.0) end)`;
    const pinnedIds = [...pinned.keys()];
    const isPinned =
      pinnedIds.length > 0
        ? sql<boolean>`(${evidence.id} = any(${textArray(pinnedIds)}))`
        : sql<boolean>`false`;
    const anchored = allAnchors.length > 0;
    // With anchors, text matches unrelated to the stay count half (a shower drain in another city).
    const textWeight = anchored ? sql`(case when (${sum}) > 0 then 0.8 else 0.4 end)` : sql`0.8`;
    const score = sql<number>`((${relational}) + ${textWeight} * (${text}) + (${recency}) + (case when ${evidence.verifiedOutcome} then 0.1 else 0 end) + (case when ${isPinned} then 1.0 else 0 end)) * ${evidence.authority} * (case when ${evidence.freshnessState} = 'stale_suspected' or ${expired} then 0.5 else 1.0 end)`;

    const sourceTypes = uniq([
      ...(query.sourceTypes ?? []),
      ...(query.kinds ?? []).flatMap((k) => (k === 'other' ? [] : KIND_SOURCE_TYPES[k])),
    ]);
    const wantsOther = (query.kinds ?? []).includes('other');
    const typeFilter: SQL[] = [];
    if (sourceTypes.length > 0 || wantsOther) {
      const known = Object.values(KIND_SOURCE_TYPES).flat();
      typeFilter.push(
        sql`(${sourceTypes.length > 0 ? sql`${evidence.sourceType} = any(${textArray(sourceTypes)})` : sql`false`} or ${
          wantsOther ? sql`not (${evidence.sourceType} = any(${textArray(known)}))` : sql`false`
        })`,
      );
    }
    const matches: SQL[] = [];
    if (allAnchors.length > 0) matches.push(sql`${evidence.anchorIds} && ${textArray(allAnchors)}`);
    if (tsq) matches.push(sql`${evidence.searchVector} @@ ${tsq}`);
    if (pinnedIds.length > 0) matches.push(isPinned);
    if (matches.length === 0) return { hits: [], more: false };

    const perSource = Math.max(1, query.perSource ?? 2);
    // The per-source cap is a window in SQL (rank within the source), applied BEFORE the page
    // offset/limit, so a long thread can never crowd out other sources or end paging early.
    const ranked = db
      .select({
        id: evidence.id,
        tenantId: evidence.tenantId,
        sourceId: evidence.sourceId,
        sourceType: evidence.sourceType,
        visibility: evidence.visibility,
        title: evidence.title,
        excerpt: evidence.excerpt,
        startOffset: evidence.startOffset,
        endOffset: evidence.endOffset,
        path: evidence.path,
        sourceTimestamp: evidence.sourceTimestamp,
        capturedAt: evidence.capturedAt,
        contentHash: evidence.contentHash,
        verifiedOutcome: evidence.verifiedOutcome,
        freshnessState: evidence.freshnessState,
        score: score.as('score'),
        textScore: text.as('text_score'),
        hitReservation: tierHit('reservation').as('hit_reservation'),
        hitUnit: tierHit('unit').as('hit_unit'),
        hitGuest: tierHit('guest').as('hit_guest'),
        hitBuilding: tierHit('building').as('hit_building'),
        hitProperty: tierHit('property').as('hit_property'),
        hitContact: tierHit('contact').as('hit_contact'),
        hitCity: tierHit('city').as('hit_city'),
        pinned: isPinned.as('pinned'),
        expired: expired.as('expired'),
        sourceRank:
          sql<number>`row_number() over (partition by ${evidence.sourceId} order by ${score} desc, ${evidence.id} asc)`.as(
            'source_rank',
          ),
      })
      .from(evidence)
      .innerJoin(
        sources,
        and(eq(sources.tenantId, evidence.tenantId), eq(sources.id, evidence.sourceId)),
      )
      .where(
        and(
          // The evidence row's own copy AND its source row (the shared history filter).
          visibilityFilter(audience, evidence),
          sql`${evidence.freshnessState} <> 'superseded'`,
          sourceAccessFilter(audience, atDate),
          sql`(${sql.join(matches, sql` or `)})`,
          ...typeFilter,
        ),
      )
      .as('ranked');
    const perSourceMax =
      audience.guest && query.perSource === undefined
        ? sql`(case when ${ranked.sourceType} in ('unit', 'property') then 8 else ${perSource} end)`
        : sql`${perSource}`;
    const rows = await db
      .select()
      .from(ranked)
      .where(sql`${ranked.sourceRank} <= ${perSourceMax}`)
      .orderBy(desc(ranked.score), asc(ranked.id))
      .limit(window.limit + 1)
      .offset(window.offset);

    const page = rows.slice(0, window.limit);
    const hits = page.map((r, i): RetrievalHit => {
      const signals: RetrievalSignals = {
        sameReservation: r.hitReservation,
        sameUnit: r.hitUnit,
        sameGuest: r.hitGuest,
        sameBuilding: r.hitBuilding,
        sameProperty: r.hitProperty,
        sameContact: r.hitContact,
        sameCity: r.hitCity,
        textScore: Number(r.textScore),
        matchedTerms: q ? matchedTerms(q, `${r.title}\n${r.excerpt}`) : [],
        pinned: r.pinned,
        freshnessState:
          r.expired && r.freshnessState === 'current'
            ? 'stale_suspected'
            : (r.freshnessState as RetrievalSignals['freshnessState']),
      };
      return {
        evidence: toEvidence(r),
        signals,
        item: {
          evidenceId: r.id as EvidenceItem['evidenceId'],
          sourceId: r.sourceId as EvidenceItem['sourceId'],
          sourceType: r.sourceType as SourceType,
          kind: kindOfSourceType(r.sourceType),
          title: clip(r.title, 300),
          excerpt: clip(r.excerpt, 2000),
          relevanceReason: reasonOf(signals, pinned.get(r.id)),
          score: Math.round(Number(r.score) * 10_000) / 10_000,
          rank: window.offset + i + 1,
          visibility: r.visibility as Visibility,
          sourceTimestamp: iso(r.sourceTimestamp),
          verifiedOutcome: r.sourceType === 'resolution' ? (r.verifiedOutcome ?? false) : null,
        },
      };
    });
    return { hits, more: rows.length > window.limit };
  };

  return {
    /**
     * Hybrid retrieval for the planner / context assembler (A-004): visibility filtered before
     * return (D-011), `ai_eligible` only for the agent.
     */
    retrieve: async (ctx: RequestContext, query: RetrievalQuery): Promise<RetrievalHit[]> => {
      const audience = await audienceOf(db, ctx);
      const limit = Math.min(Math.max(1, query.limit ?? 20), MAX_PAGE_LIMIT);
      return (
        await retrieveWith(
          ctx,
          { ...audience, aiEligibleOnly: audience.aiEligibleOnly || query.aiEligibleOnly === true },
          query,
          { offset: 0, limit },
        )
      ).hits;
    },

    /**
     * Ranked evidence for the LEFT panel (S-005): by case (anchors from the case + evidence
     * linked to it, pinned first) or by an explicit query. Cursor-paged.
     */
    rankEvidence: async (
      ctx: RequestContext,
      target: RankTarget,
      page: PageOptions = {},
      filter: { readonly kinds?: readonly EvidenceKind[]; readonly q?: string } = {},
    ): Promise<Page<EvidenceItem>> => {
      const audience = await audienceOf(db, ctx);
      const window = pageWindow(page);
      let query: RetrievalQuery = target.query ?? {};
      const pinned = new Map<string, string>();
      if (target.caseId) {
        const anchors = await caseAnchors(ctx, target.caseId);
        if (!anchors) throw new EvidenceServiceError('not_found', 'case not found');
        const { text, ...rest } = anchors;
        query = {
          ...query,
          anchors: rest,
          text: [text, query.text].filter(Boolean).join(' ') || null,
        };
        const links = await db
          .select({ evidenceId: evidenceLinks.evidenceId, reason: evidenceLinks.relevanceReason })
          .from(evidenceLinks)
          .where(
            and(
              eq(evidenceLinks.tenantId, ctx.tenantId),
              eq(evidenceLinks.targetKind, 'case'),
              eq(evidenceLinks.targetId, target.caseId),
            ),
          );
        for (const l of links) pinned.set(l.evidenceId, l.reason);
      }
      if (filter.q) query = { ...query, text: [query.text, filter.q].filter(Boolean).join(' ') };
      if (filter.kinds) query = { ...query, kinds: filter.kinds };
      const { hits, more } = await retrieveWith(
        ctx,
        { ...audience, aiEligibleOnly: audience.aiEligibleOnly || query.aiEligibleOnly === true },
        query,
        window,
        pinned,
      );
      return offsetPage(
        hits.map((h) => h.item),
        window,
        more,
      );
    },

    /** The original record with provenance (D-013, S-006). Secrets are always placeholders. */
    getSource: async (ctx: RequestContext, sourceId: string): Promise<EvidenceSource> => {
      const audience = await audienceOf(db, ctx);
      const [row] = await db
        .select()
        .from(sources)
        .where(and(eq(sources.id, sourceId), visibilityFilter(audience, sources)));
      // Invisible and missing look the same (no existence oracle).
      if (!row) throw new EvidenceServiceError('not_found', 'source not found');
      // Case ids are not the source's content: a guest viewing a shared FAQ or their own thread
      // must not learn ids of cases about other stays. Only links through evidence the actor may
      // see count, and the case authorizer (or, without one, "guests get none") decides.
      const linkedIds =
        audience.guest && !deps.authorizedCaseIds
          ? []
          : (
              await db
                .selectDistinct({ caseId: evidenceLinks.targetId })
                .from(evidenceLinks)
                .innerJoin(
                  evidence,
                  and(
                    eq(evidence.tenantId, evidenceLinks.tenantId),
                    eq(evidence.id, evidenceLinks.evidenceId),
                  ),
                )
                .where(
                  and(
                    eq(evidenceLinks.tenantId, ctx.tenantId),
                    eq(evidenceLinks.targetKind, 'case'),
                    eq(evidence.sourceId, row.id),
                    visibilityFilter(audience, evidence),
                  ),
                )
                .orderBy(asc(evidenceLinks.targetId))
            ).map((l) => l.caseId);
      const allowed = deps.authorizedCaseIds
        ? new Set(await deps.authorizedCaseIds(ctx, linkedIds))
        : null;
      const linked = allowed ? linkedIds.filter((id) => allowed.has(id)) : linkedIds;
      const system = row.system as EvidenceSource['source']['system'];
      return {
        source: {
          id: row.id as EvidenceSource['source']['id'],
          tenantId: row.tenantId as EvidenceSource['source']['tenantId'],
          sourceType: row.sourceType as SourceType,
          title: row.title,
          visibility: row.visibility as Visibility,
          system,
          externalRef: row.externalRef,
          version: row.version,
          effectiveFrom: iso(row.effectiveFrom),
          effectiveUntil: iso(row.effectiveUntil),
          supersededBy: row.supersededBy as EvidenceSource['source']['supersededBy'],
          sourceTimestamp: iso(row.sourceTimestamp),
          capturedAt: row.capturedAt.toISOString(),
          contentHash: row.contentHash,
        },
        provenance: {
          system,
          externalRef: row.externalRef,
          importedAt: row.createdAt.toISOString(),
          importRunId: row.sourceLineage.importBatchId,
          contentHash: row.contentHash,
          version: row.version,
          supersededBy: row.supersededBy as EvidenceSource['provenance']['supersededBy'],
        },
        content: row.content as EvidenceSource['content'],
        redactions: row.redactions,
        linkedCaseIds: linked as EvidenceSource['linkedCaseIds'],
      };
    },

    /** Records why an evidence item matters for a case/problem/action (idempotent per target). */
    linkEvidence: async (ctx: RequestContext, input: LinkEvidenceInput): Promise<EvidenceLink> => {
      if (ctx.actor.kind === 'guest')
        throw new EvidenceServiceError('forbidden', 'guests cannot link evidence');
      const audience = await audienceOf(db, ctx);
      const [ev] = await db
        .select({ id: evidence.id })
        .from(evidence)
        .where(and(eq(evidence.id, input.evidenceId), visibilityFilter(audience, evidence)));
      if (!ev) throw new EvidenceServiceError('not_found', 'evidence not found');
      const createdBy: ActorRef = actorRefOf(ctx.actor);
      const createdAt = now();
      const retrieval = {
        method: input.retrieval?.method ?? 'manual',
        runId: input.retrieval?.runId ?? (ctx.actor.kind === 'agent' ? ctx.actor.runId : null),
        query: input.retrieval?.query ?? null,
      };
      const id = `evl_${randomBytes(16).toString('hex')}`;
      const [row] = await db
        .insert(evidenceLinks)
        .values({
          tenantId: ctx.tenantId,
          id,
          evidenceId: input.evidenceId,
          targetKind: input.target.kind,
          targetId: input.target.id,
          relation: input.relation,
          score: input.score ?? null,
          rank: input.rank ?? null,
          relevanceReason: clip(input.relevanceReason, 500),
          retrievalMethod: retrieval.method,
          runId: retrieval.runId,
          query: retrieval.query,
          createdBy: createdBy as unknown as Record<string, unknown>,
          createdAt,
          sourceLineage: {
            sourceSystem: 'station',
            sourceFile: null,
            sourceRecordId: null,
            sourcePath: null,
            snapshotAt: null,
            importBatchId: null,
            contentSha256: '',
          },
        })
        .onConflictDoUpdate({
          target: [
            evidenceLinks.tenantId,
            evidenceLinks.evidenceId,
            evidenceLinks.targetKind,
            evidenceLinks.targetId,
            evidenceLinks.relation,
          ],
          set: {
            score: sql`excluded.score`,
            rank: sql`excluded.rank`,
            relevanceReason: sql`excluded.relevance_reason`,
          },
        })
        .returning();
      if (!row) throw new EvidenceServiceError('conflict', 'link not stored');
      return {
        id: row.id as EvidenceLink['id'],
        tenantId: row.tenantId as EvidenceLink['tenantId'],
        evidenceId: row.evidenceId as EvidenceLink['evidenceId'],
        target: { kind: row.targetKind as EvidenceLink['target']['kind'], id: row.targetId },
        relation: row.relation as EvidenceLink['relation'],
        score: row.score,
        rank: row.rank,
        relevanceReason: row.relevanceReason,
        retrieval: {
          method: row.retrievalMethod as EvidenceLink['retrieval']['method'],
          runId: row.runId as EvidenceLink['retrieval']['runId'],
          query: row.query,
        },
        createdBy: row.createdBy as unknown as ActorRef,
        createdAt: row.createdAt.toISOString(),
      };
    },
  };
};

export type ContextService = ReturnType<typeof createContextService>;

interface EvidenceRowLite {
  readonly id: string;
  readonly tenantId: string;
  readonly sourceId: string;
  readonly sourceType: string;
  readonly visibility: string;
  readonly excerpt: string;
  readonly startOffset: number | null;
  readonly endOffset: number | null;
  readonly path: string | null;
  readonly sourceTimestamp: Date | null;
  readonly capturedAt: Date;
  readonly contentHash: string;
}
