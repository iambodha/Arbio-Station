import type {
  GuestBackupCodeRelease,
  GuestCase,
  GuestCaseDetail,
  GuestNotification,
  GuestReplyRequestSchema,
  GuestRequest,
  GuestSignal,
  GuestStay,
  RequestContext,
} from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { CaseService } from '../cases/index.js';
import type { ContextService } from '../context/index.js';
import { type AccessSecretCipher, revealAccessSecret } from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import { accessSecrets } from '../db/evidence-schema.js';
import { approvedReleaseIn, releaseBackupCode } from './backup-code.js';
import {
  type CaseEventsReader,
  caseHistoryReader,
  guestCase,
  guestCaseDetailOf,
  guestCaseIds,
  guestSnapshots,
} from './cases.js';
import type { GuestConversationPort, TurnAck } from './conversation-port.js';
import { GuestError } from './errors.js';
import { deriveNotifications, markRead, withReadState } from './notifications.js';
import { type GuestPage, type GuestPageQuery, guestPage } from './paging.js';
import {
  type CreateGuestRequestBody,
  cancelRequest,
  createRequest,
  listRequestRows,
  requestRow,
  requestView,
} from './requests.js';
import { requireGuestScope } from './session.js';
import {
  guestStayOf,
  guestText,
  insideBookingWindow,
  loadStayFacts,
  type StayFacts,
  stageOf,
} from './stay.js';

export type GuestReplyBody = z.infer<typeof GuestReplyRequestSchema>;

export interface GuestServiceDeps {
  readonly db: Db;
  /** The single case reader/writer (composition root). */
  readonly cases: CaseService;
  /** W1 context engine (guest-visible guide articles). Without it the guide list is empty. */
  readonly context?: ContextService;
  /** Vault cipher (wifi password, backup code). Without it: no wifi, backup code 503. */
  readonly cipher: AccessSecretCipher | null;
  readonly now: () => Date;
  /** Central conversation pipeline (W4). Without it replies are 501 and requests are not forwarded. */
  readonly conversations?: GuestConversationPort | null;
  /** Case events (CaseService.events once merged). Default: the case history table. */
  readonly caseEvents?: CaseEventsReader;
  readonly onForwardError?: (error: unknown) => void;
}

/** Labels of structured reply buttons, stored as the turn's original text (what the guest tapped). */
const REPLY_TEXT: Record<GuestReplyBody['kind'], string> = {
  confirm_fixed: 'It works again.',
  still_broken: 'It is still not working.',
  add_info: 'More information.',
  confirm_move: 'Yes, I accept the move.',
  decline_move: 'No, I do not want to move.',
  request_human: 'I would like to talk to a person.',
};

/**
 * The guest portal service: every /v1/guest/* operation, framework-agnostic. Every function takes
 * the RequestContext built by resolveGuestContext (tenant + reservation + stay window bound) and
 * returns contract types (guest-safe projections only, G-005).
 */
export const createGuestService = (deps: GuestServiceDeps) => {
  const { db, cases } = deps;
  const events = deps.caseEvents ?? caseHistoryReader(db);
  const conversations = deps.conversations ?? null;

  const snapshotsOf = async (ctx: RequestContext) =>
    guestSnapshots(cases, ctx, await guestCaseIds(cases, ctx));

  const releaseReady = async (ctx: RequestContext, facts: StayFacts, now: Date) =>
    insideBookingWindow(facts.reservation, now) &&
    approvedReleaseIn(facts.reservation.id, await snapshotsOf(ctx)) !== null;

  const wifiPassword = async (ctx: RequestContext, facts: StayFacts): Promise<string | null> => {
    if (!deps.cipher || !facts.unit.wifiSecretId || !facts.unit.wifiSsid) return null;
    // The vault scopes wifi to the unit (no reservation), so the read runs as the platform on
    // behalf of the guest; it is audited like every vault read.
    const system = {
      tenantId: ctx.tenantId,
      actor: { kind: 'system', component: 'job_runner' },
      scopes: [],
      correlationId: ctx.correlationId,
    } satisfies RequestContext;
    return revealAccessSecret(
      db,
      deps.cipher,
      system,
      facts.unit.wifiSecretId,
      `guest stay wifi (reservation ${facts.reservation.id})`,
    );
  };

  const guide = async (ctx: RequestContext, facts: StayFacts): Promise<GuestStay['guide']> => {
    if (!deps.context) return [];
    const hits = await deps.context.retrieve(ctx, {
      anchors: { reservationIds: [facts.reservation.id] },
      sourceTypes: ['knowledge_article'],
      limit: 30,
      perSource: 1,
    });
    const seen = new Set<string>();
    return hits.flatMap(({ item }) => {
      if (item.visibility !== 'guest' || seen.has(item.sourceId)) return [];
      seen.add(item.sourceId);
      return [
        {
          sourceId: item.sourceId,
          title: guestText(item.title, 200),
          summary: guestText(item.excerpt, 1000),
        },
      ];
    });
  };

  const requestsOf = async (ctx: RequestContext): Promise<GuestRequest[]> => {
    const rows = await listRequestRows(db, ctx);
    const linked = [...new Set(rows.map((r) => r.caseId).filter((c): c is string => c !== null))];
    const snaps = new Map(
      (await guestSnapshots(cases, ctx, linked)).map((s) => [s.case.id, s] as const),
    );
    return rows.map((r) => requestView(r, r.caseId ? (snaps.get(r.caseId) ?? null) : null));
  };

  const notificationsOf = async (ctx: RequestContext): Promise<GuestNotification[]> => {
    const actor = requireGuestScope(ctx, 'guest:notifications:read');
    const caseItems = [];
    for (const id of await guestCaseIds(cases, ctx)) {
      caseItems.push({ view: await guestCase(cases, ctx, id), events: await events(ctx, id) });
    }
    return withReadState(
      db,
      ctx,
      deriveNotifications(ctx, actor.reservationId, caseItems, await requestsOf(ctx)),
    );
  };

  const binding = (ctx: RequestContext, list: string) => ({
    list,
    reservationId: requireGuestScope(ctx, 'guest:stay:read').reservationId,
  });

  return {
    async stay(ctx: RequestContext): Promise<GuestStay> {
      const facts = await loadStayFacts(db, ctx);
      const now = deps.now();
      const [hasCode] = await db
        .select({ id: accessSecrets.id })
        .from(accessSecrets)
        .where(
          and(
            eq(accessSecrets.tenantId, ctx.tenantId),
            eq(accessSecrets.reservationId, facts.reservation.id),
            eq(accessSecrets.kind, 'access_code'),
          ),
        )
        .limit(1);
      const stage = stageOf(facts.reservation, now);
      const during = ['arrival_day', 'in_stay', 'departure_day'].includes(stage);
      return guestStayOf(facts, now, {
        wifiPassword: during ? await wifiPassword(ctx, facts) : null,
        guide: await guide(ctx, facts),
        reservationHasCode: hasCode !== undefined,
        backupCodeAvailable: await releaseReady(ctx, facts, now),
      });
    },

    async listCases(
      ctx: RequestContext,
      query: GuestPageQuery = {},
    ): Promise<GuestPage<GuestCase>> {
      const ids = await guestCaseIds(cases, ctx);
      const views: GuestCase[] = [];
      for (const id of ids) views.push(await guestCase(cases, ctx, id));
      views.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.caseId.localeCompare(b.caseId),
      );
      return guestPage(views, query, binding(ctx, 'cases'));
    },

    async getCase(ctx: RequestContext, caseId: string): Promise<GuestCaseDetail> {
      const view = await guestCase(cases, ctx, caseId);
      const [snapshot] = await guestSnapshots(cases, ctx, [view.caseId]);
      if (!snapshot) throw new GuestError('not_found', 404, 'Case not found');
      return guestCaseDetailOf(view, await events(ctx, view.caseId), snapshot);
    },

    /** A structured reply about THIS case, stored as a turn of the guest's web conversation. */
    async reply(
      ctx: RequestContext,
      caseId: string,
      body: GuestReplyBody,
      idempotencyKey: string,
    ): Promise<TurnAck> {
      requireGuestScope(ctx, 'guest:cases:write');
      const view = await guestCase(cases, ctx, caseId);
      if (!view.allowedReplies.includes(body.kind)) {
        throw new GuestError(
          'invalid_transition',
          409,
          `"${body.kind}" is not possible for this case now`,
        );
      }
      if (body.kind === 'add_info' && !body.text) {
        throw new GuestError('validation_failed', 400, 'text is required for add_info');
      }
      if (!conversations) {
        throw new GuestError(
          'not_implemented',
          501,
          'Replies are stored as conversation turns; the conversations module is not wired yet',
        );
      }
      const signal: GuestSignal | undefined =
        body.kind === 'add_info'
          ? undefined
          : { kind: body.kind, caseId: view.caseId, problemId: null };
      return conversations.submitGuestTurn(
        ctx,
        {
          text: body.text ?? REPLY_TEXT[body.kind],
          ...(body.language ? { language: body.language } : {}),
          observedAt: body.observedAt,
          ...(signal ? { signal } : {}),
          about: { caseId: view.caseId },
          ...(body.attachmentIds ? { attachmentIds: body.attachmentIds } : {}),
        },
        idempotencyKey,
      );
    },

    async listRequests(
      ctx: RequestContext,
      query: GuestPageQuery = {},
    ): Promise<GuestPage<GuestRequest>> {
      return guestPage(await requestsOf(ctx), query, binding(ctx, 'requests'));
    },

    async createRequest(
      ctx: RequestContext,
      body: CreateGuestRequestBody,
      idempotencyKey: string,
    ): Promise<GuestRequest> {
      requireGuestScope(ctx, 'guest:requests:write');
      const facts = await loadStayFacts(db, ctx);
      const row = await createRequest(
        {
          db,
          cases,
          now: deps.now(),
          conversations,
          ...(deps.onForwardError ? { onForwardError: deps.onForwardError } : {}),
        },
        ctx,
        facts,
        body,
        idempotencyKey,
      );
      const [snapshot] = row.caseId ? await guestSnapshots(cases, ctx, [row.caseId]) : [];
      return requestView(row, snapshot ?? null);
    },

    async cancelRequest(ctx: RequestContext, requestId: string): Promise<GuestRequest> {
      const row = await requestRow(db, ctx, requestId);
      const [snapshot] = row.caseId ? await guestSnapshots(cases, ctx, [row.caseId]) : [];
      const updated = await cancelRequest(
        { db, now: deps.now(), conversations },
        ctx,
        row,
        requestView(row, snapshot ?? null),
      );
      return requestView(updated, snapshot ?? null);
    },

    async listNotifications(
      ctx: RequestContext,
      query: GuestPageQuery = {},
    ): Promise<GuestPage<GuestNotification>> {
      return guestPage(await notificationsOf(ctx), query, binding(ctx, 'notifications'));
    },

    async markNotificationRead(
      ctx: RequestContext,
      notificationId: string,
    ): Promise<GuestNotification> {
      return markRead({ db, now: deps.now() }, ctx, await notificationsOf(ctx), notificationId);
    },

    /** The ONLY call that returns an access code (SEC-005). Policy-gated, vault-audited. */
    async revealBackupCode(ctx: RequestContext): Promise<GuestBackupCodeRelease> {
      requireGuestScope(ctx, 'guest:access:reveal');
      const facts = await loadStayFacts(db, ctx);
      return releaseBackupCode(
        { db, cipher: deps.cipher, now: deps.now() },
        ctx,
        facts,
        await snapshotsOf(ctx),
      );
    },
  };
};

export type GuestService = ReturnType<typeof createGuestService>;
