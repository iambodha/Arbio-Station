import { createHash, randomBytes } from 'node:crypto';
import {
  type ApprovalCard,
  actorRefOf,
  type CaseWorkspace,
  type Case as ContractCase,
  DEFAULT_PAGE_LIMIT,
  type DomainEvent,
  type EvidenceItem,
  type GuestCase,
  hasScopes,
  MAX_PAGE_LIMIT,
  type Problem,
  ProblemSchema,
  type RequestContext,
  type Resolution,
  type Scope,
  type ToolDef,
} from '@arbio-station/contracts';
import {
  decideCase,
  type OperationsCommand,
  OperationsError,
  type OperationsEvent,
  OperationsEventSchema,
  type OperationsSnapshot,
  OperationsSnapshotSchema,
  redactText,
} from '@arbio-station/tickets';
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  type AuthorizationInput,
  approvalCard,
  approvalExpiry,
  authorize,
  mayApprove,
} from '../policy/index.js';
import { chainHash, GENESIS_HASH } from '../store/canonical-json.js';
import { type VerificationClaim, VerificationService } from '../verification/index.js';
import { guestCaseOf, operationsRowOf, timelineItemOf } from './projections.js';
import { caseActions, caseHistory, caseProblems, caseSnapshots, caseWorkOutbox } from './schema.js';

export interface CaseServiceOptions {
  readonly db: Db;
  readonly now?: () => string;
  readonly eventId?: () => string;
  readonly tool?: (id: string) => ToolDef | undefined;
  /** Evidence adapter returns authorized, redacted items for the action evidence ids. */
  readonly evidence?: (ctx: RequestContext, ids: readonly string[]) => Promise<EvidenceItem[]>;
  readonly policyFacts?: (
    ctx: RequestContext,
    c: ContractCase,
  ) => Promise<AuthorizationInput['facts']>;
  /** W1 supplies known-secret/PII filtering for text from live evidence sources. */
  readonly redact?: (ctx: RequestContext, text: string) => string;
  /** Runs IN the event/snapshot transaction. W3b uses this to write jobs/outbox. Must not call adapters. */
  readonly onEvents?: (
    tx: Db,
    ctx: RequestContext,
    records: readonly OperationsEvent[],
  ) => Promise<void>;
}
export type CaseServiceCommand =
  | Exclude<OperationsCommand, { type: 'authorize_action' | 'record_resolution' }>
  | { readonly type: 'authorize_action'; readonly actionId: string }
  | {
      readonly type: 'verify_problem';
      readonly problemId: string;
      readonly claim: VerificationClaim;
    }
  /**
   * Reopen with the staff member's reason: the transition to investigating and the reason note
   * are decided together and committed in ONE compare-and-swap write (both or neither).
   */
  | {
      readonly type: 'reopen';
      readonly nextEvent: Extract<OperationsCommand, { type: 'transition' }>['nextEvent'];
      readonly note: Extract<OperationsCommand, { type: 'add_note' }>['note'];
    };
export interface OperationsQuery {
  readonly view?:
    | 'all'
    | 'needs_me'
    | 'ai_managing'
    | 'waiting'
    | 'sla_risk'
    | 'needs_human'
    | 'recently_resolved';
  readonly propertyId?: string;
  readonly propertyIds?: readonly string[];
  readonly assigneeIds?: readonly string[];
  readonly aiStates?: readonly string[];
  readonly buildingId?: string;
  readonly team?: string;
  readonly type?: ContractCase['category'];
  readonly states?: readonly ContractCase['state'][];
  readonly priorities?: readonly ContractCase['priority'][];
  readonly categories?: readonly ContractCase['category'][];
  /** "me", "unassigned" or a staff id. */
  readonly assignee?: string;
  /** Case-insensitive substring of the case title. */
  readonly q?: string;
  readonly sort?: 'priority' | 'sla' | 'updated' | 'created';
  /** Default: ascending for priority/sla, descending for updated/created. */
  readonly order?: 'asc' | 'desc';
  readonly cursor?: string | null;
  readonly limit?: number;
}

const ensureScope = (ctx: RequestContext, scope: Scope) => {
  if (!hasScopes(ctx, [scope])) throw new OperationsError('forbidden', `Missing ${scope}`);
};
const isElevated = (ctx: RequestContext) =>
  ctx.actor.kind === 'staff' &&
  ctx.actor.roles.some((r) => ['senior', 'manager', 'admin'].includes(r));
const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22);
const cursorOf = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const readCursor = (value: string): unknown => {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new OperationsError('validation_failed', 'Invalid cursor');
  }
};
const limitOf = (n = DEFAULT_PAGE_LIMIT) => {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE_LIMIT)
    throw new OperationsError('validation_failed', `Limit must be 1..${MAX_PAGE_LIMIT}`);
  return n;
};
const pageResult = <T>(data: T[], limit: number, nextCursor: string | null) => ({
  data,
  meta: { nextCursor, limit, hasMore: nextCursor !== null },
});
const checkAccess = (ctx: RequestContext, c: ContractCase): void => {
  if (c.tenantId !== ctx.tenantId) throw new OperationsError('not_found', 'Case not found');
  if (ctx.actor.kind === 'guest') {
    if (!c.scope.reservationIds.includes(ctx.actor.reservationId))
      throw new OperationsError('not_found', 'Case not found');
  } else if (ctx.actor.kind === 'staff' && !isElevated(ctx) && c.owner.team !== ctx.actor.team)
    throw new OperationsError('forbidden', 'Case belongs to another team');
};

/** The snapshot JSON lists searchable by item: a fixed allow-list of static SQL fragments. */
const SNAPSHOT_LISTS = {
  approvals: sql`${caseSnapshots.snapshot}->'approvals'`,
  resolutions: sql`${caseSnapshots.snapshot}->'resolutions'`,
} as const satisfies Record<string, SQL>;

const canAccess = (ctx: RequestContext, c: ContractCase): boolean => {
  try {
    checkAccess(ctx, c);
    return true;
  } catch {
    return false;
  }
};

/** The operational writer. A compare-and-swap plus all events/read models/outbox share one DB transaction. */
export class CaseService {
  readonly #now: () => string;
  readonly #eventId: () => string;
  constructor(readonly options: CaseServiceOptions) {
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#eventId = options.eventId ?? (() => `evt_${randomBytes(16).toString('hex')}`);
  }

  async #read(
    ctx: RequestContext,
    caseId: string,
    approvalId?: string,
  ): Promise<OperationsSnapshot | null> {
    const [row] = await this.options.db
      .select({ snapshot: caseSnapshots.snapshot })
      .from(caseSnapshots)
      .where(and(eq(caseSnapshots.tenantId, ctx.tenantId), eq(caseSnapshots.caseId, caseId)))
      .limit(1);
    if (!row) return null;
    const s = OperationsSnapshotSchema.parse(row.snapshot);
    const card = approvalId ? s.approvals.find((a) => a.approvalId === approvalId) : undefined;
    if (!card || !mayApprove(ctx, card.requiredApprover)) checkAccess(ctx, s.case);
    return s;
  }

  async snapshot(ctx: RequestContext, caseId: string): Promise<OperationsSnapshot> {
    ensureScope(ctx, 'cases:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Use guestCase for guest projection');
    const s = await this.#read(ctx, caseId);
    if (!s) throw new OperationsError('not_found', 'Case not found');
    return s;
  }

  async execute<T extends RequestContext>(
    ctx: T,
    caseId: string,
    command: CaseServiceCommand,
    options: { readonly ifMatch: number },
  ): Promise<{
    case: T['actor']['kind'] extends 'guest'
      ? GuestCase
      : 'guest' extends T['actor']['kind']
        ? ContractCase | GuestCase
        : ContractCase;
    eventIds: string[];
    events: OperationsEvent['event'][];
  }>;
  async execute(
    ctx: RequestContext,
    caseId: string,
    command: CaseServiceCommand,
    { ifMatch }: { readonly ifMatch: number },
  ): Promise<{
    case: ContractCase | GuestCase;
    eventIds: string[];
    events: OperationsEvent['event'][];
  }> {
    // TypeScript is not a runtime authority boundary. Only this service calls a verifier.
    if ((command as { type: string }).type === 'record_resolution')
      throw new OperationsError('forbidden', 'Use verify_problem to record a resolution');
    if (!Number.isInteger(ifMatch) || ifMatch < 0)
      throw new OperationsError('precondition_failed', 'A numeric If-Match version is required');
    ensureScope(
      ctx,
      command.type === 'verify_problem'
        ? ctx.actor.kind === 'guest'
          ? 'guest:cases:write'
          : 'cases:resolve'
        : command.type === 'expire_approval'
          ? 'actions:operate'
          : command.type === 'decide_approval'
            ? 'approvals:decide'
            : command.type === 'propose_action' || command.type === 'authorize_action'
              ? 'actions:propose'
              : command.type === 'confirm_action' && command.proof.kind === 'human_assertion'
                ? 'actions:assert'
                : command.type.endsWith('_action')
                  ? 'actions:operate'
                  : 'cases:write',
    );
    if (
      (ctx.actor.kind === 'guest' && command.type !== 'verify_problem') ||
      ctx.actor.kind === 'external' ||
      (ctx.actor.kind === 'service' && ctx.actor.serviceId !== 'worker')
    )
      throw new OperationsError('forbidden', 'Actor cannot write operational state');
    const previous = await this.#read(
      ctx,
      caseId,
      command.type === 'decide_approval' ? command.approvalId : undefined,
    );
    if ((previous?.case.version ?? 0) !== ifMatch)
      throw new OperationsError('precondition_failed', 'Case version changed');
    if (command.type === 'open') checkAccess(ctx, command.case);
    const now = this.#now();
    let internal: OperationsCommand;
    /** Decided after `internal` on its after-image, written in the same transaction. */
    const followUps: OperationsCommand[] = [];
    if (command.type === 'reopen') {
      internal = {
        type: 'transition',
        to: 'investigating',
        reason: 'reopened_by_staff',
        nextEvent: command.nextEvent,
        waitingOn: null,
        escalation: null,
        cancellation: null,
      };
      followUps.push({ type: 'add_note', note: command.note });
    } else if (command.type === 'authorize_action') {
      const a = previous?.actions.find((a) => a.id === command.actionId);
      if (!a || !previous) throw new OperationsError('not_found', 'Action not found');
      const tool = this.options.tool?.(a.toolId);
      if (!tool) throw new OperationsError('validation_failed', 'Tool is not registered');
      const facts = await this.options.policyFacts?.(ctx, previous.case);
      const policy = authorize(ctx, { tool, input: a.input, case: previous.case, facts }, now);
      const approval =
        policy.decision === 'needs_approval'
          ? approvalCard(
              { ...ctx, scopes: [...ctx.scopes, 'approvals:read'] },
              {
                approvalId: `apr_${randomBytes(16).toString('hex')}`,
                action: a,
                case: previous.case,
                policy,
                impact: null,
                evidence: (await this.options.evidence?.(ctx, a.evidenceIds)) ?? [],
                alternatives: [
                  {
                    id: 'take_over',
                    label: 'Take over',
                    toolId: null,
                    preview: 'Handle this case manually.',
                    cost: null,
                  },
                ],
                cost:
                  typeof a.input.amountEur === 'number'
                    ? { amountMinor: Math.round(a.input.amountEur * 100), currency: 'EUR' }
                    : null,
                expiresAt: approvalExpiry(tool, now),
              },
              now,
            )
          : undefined;
      internal = { ...command, policy, approval };
    } else if (command.type === 'verify_problem') {
      if (!previous) throw new OperationsError('not_found', 'Case not found');
      internal = {
        type: 'record_resolution',
        resolution: new VerificationService(() => now).verify(
          ctx,
          previous,
          command.problemId,
          command.claim,
        ),
      };
    } else {
      if (command.type === 'decide_approval') {
        const card = previous?.approvals.find((a) => a.approvalId === command.approvalId);
        if (!card || !mayApprove(ctx, card.requiredApprover))
          throw new OperationsError('forbidden', 'Outside approval authority');
      }
      internal = command;
    }
    if (internal.type === 'record_resolution') {
      const r = internal.resolution;
      const who = actorRefOf(ctx.actor);
      if (r.verifiedBy.kind !== who.kind || r.verifiedBy.id !== who.id || r.verifiedAt > now)
        throw new OperationsError('forbidden', 'Resolution actor/time mismatch');
      if (
        ctx.actor.kind === 'staff' &&
        !['staff_verification', 'human_override'].includes(r.method)
      )
        throw new OperationsError('forbidden', 'Staff must use a typed verification or override');
    }
    // Reject credential fields rather than placing them in immutable history. Free text is
    // filtered before snapshots, event payloads or the outbox can see it.
    const clean = (value: unknown, key = '', structured = false): unknown => {
      if (
        /^(?:access_?code|door_?code|key_?box_?code|password|secret|token|pin|credential)$/i.test(
          key,
        ) &&
        value != null
      )
        throw new OperationsError('validation_failed', 'Credentials cannot enter case history');
      if (typeof value === 'string') {
        if (
          structured ||
          !/^(?:text|statement|reason|title|summary|inputPreview|rationale|symptoms|selfHelpTried|guestImpact|note|description|detail)$/.test(
            key,
          )
        )
          return value;
        return this.options.redact?.(ctx, redactText(value)) ?? redactText(value);
      }
      if (Array.isArray(value)) return value.map((item) => clean(item, key, structured));
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([k, v]) => [
            k,
            clean(v, k, structured || ['input', 'receipt', 'fingerprint'].includes(k)),
          ]),
        );
      return value;
    };
    const records: OperationsEvent[] = [];
    let state = previous;
    for (const step of [internal, ...followUps]) {
      const emitted = decideCase(state, caseId, clean(step) as OperationsCommand, {
        request: ctx,
        now,
        eventId: this.#eventId,
      });
      records.push(...emitted);
      state = emitted.at(-1)?.snapshot ?? state;
    }
    const final = records.at(-1)?.snapshot;
    if (!final) throw new OperationsError('validation_failed', 'Command produced no state');
    const c = final.case;
    const row = {
      tenantId: ctx.tenantId,
      caseId,
      version: c.version,
      snapshot: final,
      state: c.state,
      team: c.owner.team,
      assignee: c.owner.assigneeStaffId,
      propertyId: c.scope.propertyId,
      buildingId: c.scope.buildingId,
      category: c.category,
      agentMode: c.agentMode,
      priority: PRIORITIES.indexOf(c.priority),
      slaRisk: c.sla.risk,
      slaDueAt: c.sla.dueAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
    await this.options.db.transaction(async (tx) => {
      const updated = previous
        ? await tx
            .update(caseSnapshots)
            .set(row)
            .where(
              and(
                eq(caseSnapshots.tenantId, ctx.tenantId),
                eq(caseSnapshots.caseId, caseId),
                eq(caseSnapshots.version, ifMatch),
              ),
            )
            .returning({ id: caseSnapshots.caseId })
        : await tx
            .insert(caseSnapshots)
            .values(row)
            .onConflictDoNothing()
            .returning({ id: caseSnapshots.caseId });
      if (!updated.length)
        throw new OperationsError('precondition_failed', 'Case version changed during write');
      for (const action of final.actions)
        await tx
          .insert(caseActions)
          .values({
            tenantId: ctx.tenantId,
            actionId: action.id,
            caseId,
            providerKey: action.idempotencyKey,
          })
          .onConflictDoNothing();
      for (const p of final.problems) {
        if (previous?.case.problemIds.includes(p.id)) {
          const changed = await tx
            .update(caseProblems)
            .set({ problem: p, reservationId: p.reservationId })
            .where(
              and(
                eq(caseProblems.tenantId, ctx.tenantId),
                eq(caseProblems.problemId, p.id),
                eq(caseProblems.caseId, caseId),
              ),
            )
            .returning({ id: caseProblems.problemId });
          if (!changed.length)
            throw new OperationsError('validation_failed', 'Problem membership is inconsistent');
        } else {
          const added = await tx
            .insert(caseProblems)
            .values({
              tenantId: ctx.tenantId,
              problemId: p.id,
              caseId,
              reservationId: p.reservationId,
              problem: p,
            })
            .onConflictDoNothing()
            .returning({ id: caseProblems.problemId });
          if (!added.length)
            throw new OperationsError('validation_failed', 'Problem already belongs to a case');
        }
      }
      const [last] = await tx
        .select({ hash: caseHistory.hash })
        .from(caseHistory)
        .where(and(eq(caseHistory.tenantId, ctx.tenantId), eq(caseHistory.caseId, caseId)))
        .orderBy(desc(caseHistory.seq))
        .limit(1);
      let previousHash = last?.hash ?? GENESIS_HASH;
      for (const record of records) {
        const hash = chainHash(previousHash, record);
        await tx.insert(caseHistory).values({
          tenantId: ctx.tenantId,
          caseId,
          seq: record.event.seq,
          record,
          previousHash,
          hash,
        });
        previousHash = hash;
      }
      await tx
        .update(caseWorkOutbox)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(caseWorkOutbox.tenantId, ctx.tenantId),
            eq(caseWorkOutbox.caseId, caseId),
            eq(caseWorkOutbox.kind, 'next_event'),
            eq(caseWorkOutbox.status, 'pending'),
          ),
        );
      if (c.nextEvent && !['resolved', 'failed', 'cancelled'].includes(c.state)) {
        await tx.insert(caseWorkOutbox).values({
          tenantId: ctx.tenantId,
          key: `${caseId}:${c.version}:next_event`,
          caseId,
          version: c.version,
          kind: 'next_event',
          dueAt: c.nextEvent.dueAt,
          payload: { caseId, version: c.version, nextEvent: c.nextEvent },
          status: 'pending',
        });
      }
      for (const { event } of records) {
        if (event.type === 'action.authorized' || event.type === 'action.execution_unknown') {
          const a = final.actions.find((a) => a.id === event.data.actionId);
          await tx.insert(caseWorkOutbox).values({
            tenantId: ctx.tenantId,
            key: event.id,
            caseId,
            version: c.version,
            kind: event.type === 'action.authorized' ? 'execute_action' : 'reconcile_action',
            dueAt: now,
            payload: { caseId, actionId: event.data.actionId, idempotencyKey: a?.idempotencyKey },
            status: 'pending',
          });
        }
      }
      await this.options.onEvents?.(tx, ctx, records);
    });
    return {
      case: ctx.actor.kind === 'guest' ? guestCaseOf(c) : c,
      eventIds: ctx.actor.kind === 'guest' ? [] : records.map((r) => r.event.id),
      events: ctx.actor.kind === 'guest' ? [] : records.map((r) => r.event),
    };
  }

  async actionHistory(ctx: RequestContext, caseId: string) {
    await this.snapshot(ctx, caseId);
    return this.options.db
      .select()
      .from(caseHistory)
      .where(and(eq(caseHistory.tenantId, ctx.tenantId), eq(caseHistory.caseId, caseId)))
      .orderBy(caseHistory.seq);
  }
  async actionCases(ctx: RequestContext, caseId?: string) {
    ensureScope(ctx, 'actions:read');
    const rows = await this.options.db
      .selectDistinct({ caseId: caseActions.caseId })
      .from(caseActions)
      .innerJoin(
        caseSnapshots,
        and(
          eq(caseActions.tenantId, caseSnapshots.tenantId),
          eq(caseActions.caseId, caseSnapshots.caseId),
        ),
      )
      .where(
        and(
          eq(caseActions.tenantId, ctx.tenantId),
          caseId ? eq(caseActions.caseId, caseId) : undefined,
          ctx.actor.kind === 'staff' && !isElevated(ctx)
            ? eq(caseSnapshots.team, ctx.actor.team)
            : undefined,
        ),
      );
    return Promise.all(rows.map((row) => this.snapshot(ctx, row.caseId)));
  }

  /** Action identity is resolved without scanning tenant snapshots. */
  async findAction(ctx: RequestContext, value: string, byProviderKey = false) {
    const [row] = await this.options.db
      .select()
      .from(caseActions)
      .where(
        and(
          eq(caseActions.tenantId, ctx.tenantId),
          byProviderKey ? eq(caseActions.providerKey, value) : eq(caseActions.actionId, value),
        ),
      )
      .limit(1);
    if (!row) throw new OperationsError('not_found', 'Action not found');
    try {
      const snapshot = await this.snapshot(ctx, row.caseId);
      const action = snapshot.actions.find((a) => a.id === row.actionId);
      if (!action) throw new OperationsError('not_found', 'Action not found');
      return { snapshot, action };
    } catch (error) {
      if (error instanceof OperationsError && error.code === 'forbidden')
        throw new OperationsError('not_found', 'Action not found');
      throw error;
    }
  }

  async operationsRows(ctx: RequestContext, query: OperationsQuery = {}) {
    ensureScope(ctx, 'cases:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Staff projection required');
    const conditions: SQL[] = [eq(caseSnapshots.tenantId, ctx.tenantId)];
    // Least privilege: non-elevated staff see only their own team's cases; elevated/lead see all.
    if (ctx.actor.kind === 'staff' && !isElevated(ctx))
      conditions.push(eq(caseSnapshots.team, ctx.actor.team));
    if (query.propertyId) conditions.push(eq(caseSnapshots.propertyId, query.propertyId));
    if (query.propertyIds?.length)
      conditions.push(inArray(caseSnapshots.propertyId, [...query.propertyIds]));
    if (query.assigneeIds?.length) {
      // Same tokens as `assignee`: "me", "unassigned" or a staff id (the staff UI sends these).
      const ids = query.assigneeIds.map((a) =>
        a === 'me' && ctx.actor.kind === 'staff' ? ctx.actor.staffId : a,
      );
      const named = ids.filter((a) => a !== 'unassigned');
      conditions.push(
        or(
          ids.includes('unassigned') ? isNull(caseSnapshots.assignee) : undefined,
          named.length ? inArray(caseSnapshots.assignee, named) : undefined,
        ) as SQL,
      );
    }
    if (query.aiStates?.length) {
      const { agentMode: mode, state } = caseSnapshots;
      // Mirrors operationsRowOf's aiState derivation (cases/projections.ts).
      const branch: Record<string, SQL> = {
        paused_by_human: sql`${mode} = 'paused'`,
        needs_human: sql`${mode} <> 'paused' AND ${state} = 'needs_human'`,
        waiting_on_tool: sql`${mode} <> 'paused' AND ${state} = 'executing'`,
        working: sql`${mode} <> 'paused' AND ${state} = 'investigating'`,
        idle: sql`${mode} <> 'paused' AND ${state} NOT IN ('needs_human', 'executing', 'investigating')`,
      };
      const parts = query.aiStates.map((a) => branch[a] ?? sql`false`);
      conditions.push(sql`(${sql.join(parts, sql` OR `)})`);
    }
    if (query.buildingId) conditions.push(eq(caseSnapshots.buildingId, query.buildingId));
    if (query.team) conditions.push(eq(caseSnapshots.team, query.team));
    if (query.type) conditions.push(eq(caseSnapshots.category, query.type));
    if (query.states?.length) conditions.push(inArray(caseSnapshots.state, [...query.states]));
    if (query.priorities?.length)
      conditions.push(
        inArray(
          caseSnapshots.priority,
          query.priorities.map((p) => PRIORITIES.indexOf(p)),
        ),
      );
    if (query.categories?.length)
      conditions.push(inArray(caseSnapshots.category, [...query.categories]));
    if (query.assignee === 'unassigned') conditions.push(isNull(caseSnapshots.assignee));
    else if (query.assignee === 'me') {
      if (ctx.actor.kind !== 'staff')
        throw new OperationsError('forbidden', 'Staff required for assignee=me');
      conditions.push(eq(caseSnapshots.assignee, ctx.actor.staffId));
    } else if (query.assignee) conditions.push(eq(caseSnapshots.assignee, query.assignee));
    if (query.q)
      conditions.push(
        sql`${caseSnapshots.snapshot}->'case'->>'title' ILIKE ${`%${query.q.replace(/[\\%_]/g, '\\$&')}%`}`,
      );
    switch (query.view) {
      case 'needs_me':
        if (ctx.actor.kind !== 'staff')
          throw new OperationsError('forbidden', 'Staff required for needs_me');
        conditions.push(
          or(
            eq(caseSnapshots.assignee, ctx.actor.staffId),
            and(eq(caseSnapshots.team, ctx.actor.team), eq(caseSnapshots.state, 'needs_human')),
          ) as SQL,
        );
        break;
      case 'ai_managing':
        conditions.push(
          eq(caseSnapshots.agentMode, 'autonomous'),
          sql`${caseSnapshots.state} NOT IN ('resolved', 'failed', 'cancelled', 'needs_human')`,
        );
        break;
      case 'waiting':
        conditions.push(eq(caseSnapshots.state, 'waiting'));
        break;
      case 'sla_risk':
        conditions.push(sql`${caseSnapshots.slaRisk} IN ('at_risk', 'breached')`);
        break;
      case 'needs_human':
        conditions.push(eq(caseSnapshots.state, 'needs_human'));
        break;
      case 'recently_resolved':
        conditions.push(
          eq(caseSnapshots.state, 'resolved'),
          gt(
            caseSnapshots.updatedAt,
            new Date(Date.parse(this.#now()) - 7 * 86400000).toISOString(),
          ),
        );
        break;
      default:
        break;
    }
    const sort = query.sort ?? 'updated';
    // All sort keys include a stable case-id tie breaker; cursors bind to tenant and full query
    // (hashed, so the opaque cursor stays within the 512-character PageCursor).
    const signature = digest({
      tenant: ctx.tenantId,
      actor: actorRefOf(ctx.actor),
      view: query.view ?? 'all',
      property: query.propertyId ?? null,
      properties: query.propertyIds ?? null,
      assignees: query.assigneeIds ?? null,
      aiStates: query.aiStates ?? null,
      building: query.buildingId ?? null,
      team: query.team ?? null,
      type: query.type ?? null,
      states: query.states ?? null,
      priorities: query.priorities ?? null,
      categories: query.categories ?? null,
      assignee: query.assignee ?? null,
      q: query.q ?? null,
      sort,
      order: query.order ?? null,
    });
    const key =
      sort === 'priority'
        ? caseSnapshots.priority
        : sort === 'sla'
          ? caseSnapshots.slaDueAt
          : sort === 'created'
            ? caseSnapshots.createdAt
            : caseSnapshots.updatedAt;
    const ascending = query.order ? query.order === 'asc' : sort === 'priority' || sort === 'sla';
    if (query.cursor) {
      const raw = readCursor(query.cursor) as {
        signature?: unknown;
        value?: unknown;
        id?: unknown;
      };
      if (
        raw?.signature !== signature ||
        typeof raw.id !== 'string' ||
        !(typeof raw.value === 'number' || typeof raw.value === 'string')
      )
        throw new OperationsError('validation_failed', 'Cursor does not match this query');
      const value = raw.value;
      const expression = sort === 'sla' ? sql`coalesce(${key}, '9999')` : key;
      conditions.push(
        or(
          ascending ? sql`${expression} > ${value}` : sql`${expression} < ${value}`,
          and(sql`${expression} = ${value}`, gt(caseSnapshots.caseId, raw.id)),
        ) as SQL,
      );
    }
    const limit = limitOf(query.limit);
    const expression = sort === 'sla' ? sql`coalesce(${key}, '9999')` : key;
    const rows = await this.options.db
      .select()
      .from(caseSnapshots)
      .where(and(...conditions))
      .orderBy(ascending ? asc(expression) : desc(expression), asc(caseSnapshots.caseId))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return pageResult(
      page.map((r) => operationsRowOf(OperationsSnapshotSchema.parse(r.snapshot))),
      limit,
      rows.length > limit && last
        ? cursorOf({
            signature,
            id: last.caseId,
            value:
              sort === 'priority'
                ? last.priority
                : sort === 'sla'
                  ? (last.slaDueAt ?? '9999')
                  : sort === 'created'
                    ? last.createdAt
                    : last.updatedAt,
          })
        : null,
    );
  }

  async timeline(
    ctx: RequestContext,
    caseId: string,
    cursor?: string | null,
    limit = DEFAULT_PAGE_LIMIT,
  ) {
    await this.snapshot(ctx, caseId);
    let before = 2147483647;
    if (cursor) {
      const raw = readCursor(cursor) as { tenant?: unknown; caseId?: unknown; before?: unknown };
      if (
        raw?.tenant !== ctx.tenantId ||
        raw.caseId !== caseId ||
        typeof raw.before !== 'number' ||
        !Number.isSafeInteger(raw.before) ||
        raw.before < 1
      )
        throw new OperationsError('validation_failed', 'Invalid timeline cursor');
      before = raw.before;
    }
    const n = limitOf(limit);
    const rows = await this.options.db
      .select()
      .from(caseHistory)
      .where(
        and(
          eq(caseHistory.tenantId, ctx.tenantId),
          eq(caseHistory.caseId, caseId),
          lt(caseHistory.seq, before),
        ),
      )
      .orderBy(desc(caseHistory.seq))
      .limit(n + 1);
    const data = rows.slice(0, n);
    return pageResult(
      data.map((r) => timelineItemOf(OperationsEventSchema.parse(r.record).event)),
      n,
      rows.length > n ? cursorOf({ tenant: ctx.tenantId, caseId, before: data.at(-1)?.seq }) : null,
    );
  }

  async workspace(ctx: RequestContext, caseId: string): Promise<CaseWorkspace> {
    const s = await this.snapshot(ctx, caseId);
    const timeline = await this.timeline(ctx, caseId);
    return {
      case: s.case,
      brief: null,
      problems: s.problems,
      subtickets: [],
      stay: null,
      conversations: [],
      recentTurns: [],
      timeline,
      plan: null,
      actions: s.actions.map((action) => ({
        action,
        label: action.toolId,
        approvalId: action.approvalId,
        lastReceiptAt: action.proof?.kind === 'receipt' ? action.proof.receipt.receivedAt : null,
      })),
      approvals: s.approvals,
      evidence: pageResult([], DEFAULT_PAGE_LIMIT, null),
      incident: null,
      agent: { mode: s.case.agentMode, activeRunId: null, lastRun: null },
      nextEvent: s.case.nextEvent,
    };
  }

  async guestCase(ctx: RequestContext, caseId: string) {
    ensureScope(ctx, 'guest:cases:read');
    if (ctx.actor.kind !== 'guest')
      throw new OperationsError('forbidden', 'Guest credential required');
    const s = await this.#read(ctx, caseId);
    if (!s) throw new OperationsError('not_found', 'Case not found');
    return guestCaseOf(s.case);
  }

  /** Correlation's read port: indexed tenant/reservation lookup, never a global event replay. */
  async problems(ctx: RequestContext, reservationId: string | null): Promise<Problem[]> {
    if (ctx.actor.kind === 'guest') {
      ensureScope(ctx, 'guest:cases:read');
      if (reservationId !== ctx.actor.reservationId)
        throw new OperationsError('forbidden', 'Reservation mismatch');
    } else ensureScope(ctx, 'problems:read');
    const conditions: SQL[] = [eq(caseProblems.tenantId, ctx.tenantId)];
    if (reservationId) conditions.push(eq(caseProblems.reservationId, reservationId));
    if (ctx.actor.kind === 'staff' && !isElevated(ctx))
      conditions.push(eq(caseSnapshots.team, ctx.actor.team));
    const rows = await this.options.db
      .select({ problem: caseProblems.problem })
      .from(caseProblems)
      .innerJoin(
        caseSnapshots,
        and(
          eq(caseProblems.tenantId, caseSnapshots.tenantId),
          eq(caseProblems.caseId, caseSnapshots.caseId),
        ),
      )
      .where(and(...conditions));
    return rows.map((r) => ProblemSchema.parse(r.problem));
  }

  /** One problem by id (indexed lookup; tenant and team access of its case). */
  async problem(ctx: RequestContext, problemId: string): Promise<Problem> {
    ensureScope(ctx, 'problems:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Staff projection required');
    const [row] = await this.options.db
      .select({ problem: caseProblems.problem, caseId: caseProblems.caseId })
      .from(caseProblems)
      .where(and(eq(caseProblems.tenantId, ctx.tenantId), eq(caseProblems.problemId, problemId)))
      .limit(1);
    if (!row || !(await this.#read(ctx, row.caseId)))
      throw new OperationsError('not_found', 'Problem not found');
    return ProblemSchema.parse(row.problem);
  }

  /**
   * The subset of `caseIds` the caller may read (same tenant/team rule as snapshot()), in one
   * indexed query. Lists of records hanging off cases (agent runs) filter with this.
   */
  async visibleCaseIds(ctx: RequestContext, caseIds: readonly string[]): Promise<Set<string>> {
    ensureScope(ctx, 'cases:read');
    if (ctx.actor.kind === 'guest' || caseIds.length === 0) return new Set();
    const rows = await this.options.db
      .select({ snapshot: caseSnapshots.snapshot })
      .from(caseSnapshots)
      .where(
        and(
          eq(caseSnapshots.tenantId, ctx.tenantId),
          inArray(caseSnapshots.caseId, [...new Set(caseIds)]),
        ),
      );
    return new Set(
      rows
        .map((r) => OperationsSnapshotSchema.parse(r.snapshot).case)
        .filter((c) => canAccess(ctx, c))
        .map((c) => c.id),
    );
  }

  /** Domain events of a case after `afterSeq`, oldest first (case stream replay). */
  async events(
    ctx: RequestContext,
    caseId: string,
    afterSeq = 0,
    limit = 1000,
  ): Promise<DomainEvent[]> {
    await this.snapshot(ctx, caseId);
    const rows = await this.options.db
      .select({ record: caseHistory.record })
      .from(caseHistory)
      .where(
        and(
          eq(caseHistory.tenantId, ctx.tenantId),
          eq(caseHistory.caseId, caseId),
          gt(caseHistory.seq, afterSeq),
        ),
      )
      .orderBy(asc(caseHistory.seq))
      .limit(limit);
    return rows.map((r) => OperationsEventSchema.parse(r.record).event);
  }

  /** Approval cards the caller may see: on a case they can access, or one they may decide. */
  async approvals(
    ctx: RequestContext,
  ): Promise<{ snapshot: OperationsSnapshot; card: ApprovalCard }[]> {
    ensureScope(ctx, 'approvals:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Staff projection required');
    const rows = await this.options.db
      .select({ snapshot: caseSnapshots.snapshot })
      .from(caseSnapshots)
      .where(
        and(
          eq(caseSnapshots.tenantId, ctx.tenantId),
          sql`jsonb_array_length(${caseSnapshots.snapshot}->'approvals') > 0`,
        ),
      )
      .orderBy(asc(caseSnapshots.caseId));
    return rows.flatMap(({ snapshot }) => {
      const s = OperationsSnapshotSchema.parse(snapshot);
      const caseVisible = canAccess(ctx, s.case);
      return s.approvals
        .filter((card) => caseVisible || mayApprove(ctx, card.requiredApprover))
        .map((card) => ({ snapshot: s, card }));
    });
  }

  /** One approval card and its case snapshot (approvers outside the case team included). */
  async approval(
    ctx: RequestContext,
    approvalId: string,
  ): Promise<{ snapshot: OperationsSnapshot; card: ApprovalCard }> {
    ensureScope(ctx, 'approvals:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Staff projection required');
    const caseId = await this.#caseContaining(ctx, 'approvals', { approvalId });
    const s = caseId ? await this.#read(ctx, caseId, approvalId) : null;
    const card = s?.approvals.find((a) => a.approvalId === approvalId);
    if (!s || !card) throw new OperationsError('not_found', 'Approval not found');
    return { snapshot: s, card };
  }

  /** One resolution by id (tenant and team access of its case). */
  async resolution(ctx: RequestContext, resolutionId: string): Promise<Resolution> {
    ensureScope(ctx, 'cases:read');
    if (ctx.actor.kind === 'guest')
      throw new OperationsError('forbidden', 'Staff projection required');
    const caseId = await this.#caseContaining(ctx, 'resolutions', { id: resolutionId });
    const r = caseId
      ? (await this.#read(ctx, caseId))?.resolutions.find((x) => x.id === resolutionId)
      : undefined;
    if (!r) throw new OperationsError('not_found', 'Resolution not found');
    return r;
  }

  async #caseContaining(
    ctx: RequestContext,
    list: keyof typeof SNAPSHOT_LISTS,
    item: Record<string, string>,
  ): Promise<string | null> {
    const [row] = await this.options.db
      .select({ caseId: caseSnapshots.caseId })
      .from(caseSnapshots)
      .where(
        and(
          eq(caseSnapshots.tenantId, ctx.tenantId),
          sql`${SNAPSHOT_LISTS[list]} @> ${JSON.stringify([item])}::jsonb`,
        ),
      )
      .limit(1);
    return row?.caseId ?? null;
  }

  async verifyHistory(ctx: RequestContext, caseId: string): Promise<boolean> {
    await this.snapshot(ctx, caseId);
    const records = await this.options.db
      .select()
      .from(caseHistory)
      .where(and(eq(caseHistory.tenantId, ctx.tenantId), eq(caseHistory.caseId, caseId)))
      .orderBy(asc(caseHistory.seq));
    let hash = GENESIS_HASH;
    let seq = 0;
    for (const r of records) {
      if (r.seq !== ++seq || r.previousHash !== hash || chainHash(hash, r.record) !== r.hash)
        return false;
      hash = r.hash;
    }
    return records.length > 0;
  }

  /** W3b inserts a durable job using this SAME transaction, then the handoff is marked dispatched. */
  async dispatchWork(
    ctx: RequestContext,
    enqueue: (tx: Db, work: typeof caseWorkOutbox.$inferSelect) => Promise<void>,
    limit = 50,
  ): Promise<number> {
    ensureScope(ctx, 'actions:operate');
    if (
      ctx.actor.kind !== 'system' &&
      !(ctx.actor.kind === 'service' && ctx.actor.serviceId === 'worker')
    )
      throw new OperationsError('forbidden', 'Worker identity required');
    return this.options.db.transaction(async (tx) => {
      const pending = await tx
        .select()
        .from(caseWorkOutbox)
        .where(and(eq(caseWorkOutbox.tenantId, ctx.tenantId), eq(caseWorkOutbox.status, 'pending')))
        .orderBy(asc(caseWorkOutbox.dueAt), asc(caseWorkOutbox.key))
        .limit(limitOf(limit))
        .for('update', { skipLocked: true });
      for (const work of pending) {
        await enqueue(tx, work);
        await tx
          .update(caseWorkOutbox)
          .set({ status: 'dispatched' })
          .where(and(eq(caseWorkOutbox.tenantId, ctx.tenantId), eq(caseWorkOutbox.key, work.key)));
      }
      return pending.length;
    });
  }
}
