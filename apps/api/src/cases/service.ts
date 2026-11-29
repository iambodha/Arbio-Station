import { createHash, randomBytes } from 'node:crypto';
import {
  type AiState,
  type ApprovalCard,
  actorRefOf,
  type CaseWorkspace,
  type Case as ContractCase,
  DEFAULT_PAGE_LIMIT,
  type DomainEvent,
  type EvidenceItem,
  type GuestCase,
  hasScopes,
  isTerminalCaseState,
  MAX_PAGE_LIMIT,
  type OperationsRow,
  OperationsViewSchema,
  type Problem,
  ProblemSchema,
  type RequestContext,
  type Resolution,
  type Scope,
  type ToolDef,
} from '@arbio-station/contracts';
import {
  type ArbioDataSource,
  decideCase,
  type OperationsCommand,
  OperationsError,
  type OperationsEvent,
  OperationsEventSchema,
  type OperationsSnapshot,
  OperationsSnapshotSchema,
  redactText,
} from '@arbio-station/tickets';
import { and, asc, desc, eq, gt, inArray, lt, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  type AuthorizationInput,
  approvalCard,
  approvalExpiry,
  authorize,
  editableFieldsOf,
  mayApprove,
} from '../policy/index.js';
import { chainHash, GENESIS_HASH } from '../store/canonical-json.js';
import { type VerificationClaim, VerificationService } from '../verification/index.js';
import { hydrateOperationsRows } from './hydration.js';
import { guestCaseOf, timelineItemOf } from './projections.js';
import { caseActions, caseHistory, caseProblems, caseSnapshots, caseWorkOutbox } from './schema.js';

export interface CaseServiceOptions {
  readonly db: Db;
  readonly pack?: ArbioDataSource;
  readonly now?: () => string;
  readonly eventId?: () => string;
  readonly tool?: (id: string) => ToolDef | undefined;
  /** Evidence adapter returns authorized, redacted items for the action evidence ids. */
  readonly evidence?: (ctx: RequestContext, ids: readonly string[]) => Promise<EvidenceItem[]>;
  readonly policyFacts?: (
    ctx: RequestContext,
    c: ContractCase,
    db?: Db,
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
  | Exclude<
      OperationsCommand,
      { type: 'authorize_action' | 'record_resolution' | 'decide_approval' }
    >
  | { readonly type: 'authorize_action'; readonly actionId: string }
  | {
      readonly type: 'decide_approval';
      readonly approvalId: string;
      readonly decision: 'approve' | 'reject' | 'take_over';
      readonly note: string | null;
      readonly modifiedInput?: Record<string, unknown>;
    }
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
  readonly buildingId?: string;
  readonly team?: string;
  readonly type?: ContractCase['category'];
  readonly states?: readonly ContractCase['state'][];
  readonly priorities?: readonly ContractCase['priority'][];
  readonly categories?: readonly ContractCase['category'][];
  /** "me", "unassigned" or a staff id. */
  readonly assignee?: string;
  readonly assigneeIds?: readonly string[];
  readonly aiStates?: readonly AiState[];
  /** Case-insensitive substring of the case title / summary / property / unit / guest. */
  readonly q?: string;
  readonly sort?:
    | 'priority'
    | 'sla'
    | 'updated'
    | 'updated_at'
    | 'created'
    | 'confidence'
    | 'property'
    | 'title';
  /** Default: ascending for priority/sla/property/title, descending for updated/created/confidence. */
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
  } else if (
    ctx.actor.kind === 'staff' &&
    !isElevated(ctx) &&
    c.owner.team !== ctx.actor.team &&
    c.pendingHandover?.toTeam !== ctx.actor.team
  )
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
            clean(
              v,
              k,
              structured || ['input', 'modifiedInput', 'receipt', 'fingerprint'].includes(k),
            ),
          ]),
        );
      return value;
    };
    const records: OperationsEvent[] = [];
    let state = previous;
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
      const facts = await this.options.policyFacts?.(ctx, previous.case, this.options.db);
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
      if (!previous || !state) throw new OperationsError('not_found', 'Case not found');
      if (
        ctx.actor.kind === 'staff' &&
        !isTerminalCaseState(state.case.state) &&
        state.case.state !== 'verifying'
      ) {
        const preSteps: OperationsCommand[] = [];
        const verifyNext = {
          kind: 'verification' as const,
          description: 'Verify reported fix',
          dueAt: now,
          followupId: null,
        };
        if (state.case.state === 'new') {
          preSteps.push({
            type: 'transition',
            to: 'investigating',
            reason: 'staff_verification_started',
            nextEvent: verifyNext,
            waitingOn: null,
            escalation: null,
            cancellation: null,
          });
        }
        preSteps.push({
          type: 'report_fix',
          problemId: command.problemId,
          nextEvent: verifyNext,
        });
        for (const step of preSteps) {
          const emitted = decideCase(state, caseId, clean(step) as OperationsCommand, {
            request: ctx,
            now,
            eventId: this.#eventId,
          });
          records.push(...emitted);
          state = emitted.at(-1)?.snapshot ?? state;
        }
      }
      internal = {
        type: 'record_resolution',
        resolution: new VerificationService(() => now).verify(
          ctx,
          state,
          command.problemId,
          command.claim,
        ),
      };
    } else if (command.type === 'decide_approval') {
      const card = previous?.approvals.find((a) => a.approvalId === command.approvalId);
      if (!card || !previous || !mayApprove(ctx, card.requiredApprover))
        throw new OperationsError('forbidden', 'Outside approval authority');
      if (command.modifiedInput !== undefined) {
        if (command.decision !== 'approve')
          throw new OperationsError(
            'validation_failed',
            'Modified input is only valid for approve',
          );
        const a = previous.actions.find((act) => act.id === card.action.actionId);
        if (!a) throw new OperationsError('not_found', 'Action not found');
        const tool = this.options.tool?.(a.toolId);
        if (!tool) throw new OperationsError('validation_failed', 'Tool is not registered');
        const editableKeys = new Set(editableFieldsOf(card).map((f) => f.key));
        for (const [k, v] of Object.entries(command.modifiedInput)) {
          if (JSON.stringify(a.input[k]) === JSON.stringify(v)) continue;
          if (
            k === 'reservationId' &&
            typeof v === 'string' &&
            !previous.case.scope.reservationIds.includes(v)
          ) {
            throw new OperationsError('forbidden', 'Action targets another reservation');
          }
          if (!editableKeys.has(k)) {
            throw new OperationsError('validation_failed', `Field "${k}" is not editable`);
          }
        }
        const merged = { ...a.input, ...command.modifiedInput };
        const parsed = tool.inputSchema.safeParse(merged);
        if (!parsed.success)
          throw new OperationsError('validation_failed', 'Modified tool input failed validation');
        const validatedInput = parsed.data as Record<string, unknown>;
        const facts = await this.options.policyFacts?.(ctx, previous.case, this.options.db);
        const policy = authorize(
          { ...ctx, scopes: [...new Set([...ctx.scopes, ...tool.requiredScopes])] },
          { tool, input: validatedInput, case: previous.case, facts },
          now,
        );
        if (policy.decision === 'forbidden') throw new OperationsError('forbidden', policy.reason);
        if (policy.requiredApprover && !mayApprove(ctx, policy.requiredApprover))
          throw new OperationsError('forbidden', 'Modified input exceeds approval authority');
        internal = {
          type: 'decide_approval',
          approvalId: command.approvalId,
          decision: 'approve',
          note: command.note,
          modifiedInput: validatedInput,
          policy,
        };
      } else {
        internal = command;
      }
    } else {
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
    const wantedAssignees = [
      ...(query.assignee ? [query.assignee] : []),
      ...(query.assigneeIds ?? []),
    ];
    if (wantedAssignees.includes('me') && ctx.actor.kind !== 'staff')
      throw new OperationsError('forbidden', 'Staff required for assignee=me');
    if (query.view === 'needs_me' && ctx.actor.kind !== 'staff')
      throw new OperationsError('forbidden', 'Staff required for needs_me');

    const limit = limitOf(query.limit);
    const nowIso = this.#now();
    const rawRows = await this.options.db
      .select({ snapshot: caseSnapshots.snapshot })
      .from(caseSnapshots)
      .where(eq(caseSnapshots.tenantId, ctx.tenantId));
    const accessible = rawRows
      .map((r) => OperationsSnapshotSchema.parse(r.snapshot))
      .filter((s) => canAccess(ctx, s.case));
    const hydrated = await hydrateOperationsRows(
      this.options.db,
      this.options.pack,
      ctx.tenantId,
      accessible,
      nowIso,
    );

    const wantedProps = new Set([
      ...(query.propertyId ? [query.propertyId] : []),
      ...(query.propertyIds ?? []),
    ]);
    const needle = query.q?.trim().toLowerCase() ?? null;
    const nonViewFiltered = hydrated.filter(({ snapshot: s, row }) => {
      const c = s.case;
      if (wantedProps.size > 0) {
        const hit =
          (c.scope.propertyId !== null && wantedProps.has(c.scope.propertyId)) ||
          (c.scope.buildingId !== null && wantedProps.has(c.scope.buildingId)) ||
          (row.property !== null && wantedProps.has(row.property.id));
        if (!hit) return false;
      }
      if (query.buildingId && c.scope.buildingId !== query.buildingId) return false;
      if (query.team && c.owner.team !== query.team) return false;
      if (query.type && c.category !== query.type) return false;
      if (query.states?.length && !query.states.includes(c.state)) return false;
      if (query.priorities?.length && !query.priorities.includes(c.priority)) return false;
      if (query.categories?.length && !query.categories.includes(c.category)) return false;
      if (wantedAssignees.length > 0) {
        const matchAssignee = wantedAssignees.some((target) =>
          target === 'unassigned'
            ? c.owner.assigneeStaffId === null
            : target === 'me'
              ? ctx.actor.kind === 'staff' && c.owner.assigneeStaffId === ctx.actor.staffId
              : c.owner.assigneeStaffId === target,
        );
        if (!matchAssignee) return false;
      }
      if (query.aiStates?.length && !query.aiStates.includes(row.aiState)) return false;
      if (needle) {
        const haystacks = [
          row.title,
          c.id,
          row.property?.name ?? '',
          row.property?.id ?? '',
          row.unit?.name ?? '',
          row.unit?.id ?? '',
          row.guest?.displayName ?? '',
          row.guest?.reservationId ?? '',
          ...s.problems.flatMap((p) => [
            p.title,
            p.facts.summary,
            p.fingerprint.symptom,
            p.fingerprint.object.label ?? '',
          ]),
        ];
        if (!haystacks.some((h) => h.toLowerCase().includes(needle))) return false;
      }
      return true;
    });

    const sevenDaysAgo = new Date(Date.parse(nowIso) - 7 * 86_400_000).toISOString();
    const matchesView = (
      item: { readonly snapshot: OperationsSnapshot; readonly row: OperationsRow },
      view: NonNullable<OperationsQuery['view']>,
    ): boolean => {
      const s = item.snapshot;
      const c = s.case;
      switch (view) {
        case 'all':
          return true;
        case 'needs_me': {
          if (ctx.actor.kind !== 'staff' || isTerminalCaseState(c.state)) return false;
          const { staffId, team } = ctx.actor;
          return (
            c.owner.assigneeStaffId === staffId ||
            (c.owner.team === team &&
              (c.state === 'needs_human' ||
                (c.state === 'new' && c.owner.assigneeStaffId === null))) ||
            (c.pendingHandover?.toTeam === team &&
              (!c.pendingHandover.toStaffId || c.pendingHandover.toStaffId === staffId)) ||
            s.approvals.some(
              (card) => card.status === 'pending' && mayApprove(ctx, card.requiredApprover),
            )
          );
        }
        case 'ai_managing':
          return (
            c.agentMode === 'autonomous' &&
            !['resolved', 'failed', 'cancelled', 'needs_human'].includes(c.state)
          );
        case 'waiting':
          return c.state === 'waiting';
        case 'sla_risk':
          return c.sla.risk === 'at_risk' || c.sla.risk === 'breached';
        case 'needs_human':
          return c.state === 'needs_human';
        case 'recently_resolved':
          return c.state === 'resolved' && c.updatedAt > sevenDaysAgo;
      }
    };

    const viewCounts = Object.fromEntries(
      OperationsViewSchema.options.map((v) => [
        v,
        nonViewFiltered.filter((item) => matchesView(item, v)).length,
      ]),
    ) as Record<NonNullable<OperationsQuery['view']>, number>;

    const activeView = query.view ?? 'all';
    const viewFiltered =
      activeView === 'all'
        ? nonViewFiltered
        : nonViewFiltered.filter((item) => matchesView(item, activeView));

    const normSort = (query.sort === 'updated_at' ? 'updated' : query.sort) ?? 'updated';
    const ascending = query.order
      ? query.order === 'asc'
      : ['priority', 'sla', 'property', 'title'].includes(normSort);
    // All sort keys include a stable case-id tie breaker; cursors bind to tenant and full query
    // (hashed, so the opaque cursor stays within the 512-character PageCursor).
    const signature = digest({
      tenant: ctx.tenantId,
      actor: actorRefOf(ctx.actor),
      view: activeView,
      property: query.propertyId ?? null,
      propertyIds: query.propertyIds ?? null,
      building: query.buildingId ?? null,
      team: query.team ?? null,
      type: query.type ?? null,
      states: query.states ?? null,
      priorities: query.priorities ?? null,
      categories: query.categories ?? null,
      assignee: query.assignee ?? null,
      assigneeIds: query.assigneeIds ?? null,
      aiStates: query.aiStates ?? null,
      q: query.q ?? null,
      sort: normSort,
      order: query.order ?? null,
    });

    const sortKeyOf = (item: {
      readonly snapshot: OperationsSnapshot;
      readonly row: OperationsRow;
    }): number | string => {
      switch (normSort) {
        case 'priority':
          return PRIORITIES.indexOf(item.snapshot.case.priority);
        case 'sla':
          return item.snapshot.case.sla.dueAt ?? '9999';
        case 'created':
          return item.snapshot.case.createdAt;
        case 'confidence':
          return item.row.confidence ?? (ascending ? 2 : -1);
        case 'property':
          return item.row.property?.name.toLowerCase() ?? (ascending ? '\uffff' : '');
        case 'title':
          return item.row.title.toLowerCase();
        case 'updated':
          return item.snapshot.case.updatedAt;
      }
    };
    const compareKeys = (a: number | string, b: number | string): number => {
      if (a === b) return 0;
      const cmp = a < b ? -1 : 1;
      return ascending ? cmp : -cmp;
    };

    let sorted = [...viewFiltered].sort((a, b) => {
      const cmp = compareKeys(sortKeyOf(a), sortKeyOf(b));
      return cmp !== 0 ? cmp : a.row.caseId.localeCompare(b.row.caseId);
    });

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
      const cursorVal = raw.value;
      const cursorId = raw.id;
      sorted = sorted.filter((item) => {
        const cmp = compareKeys(sortKeyOf(item), cursorVal);
        return cmp > 0 || (cmp === 0 && item.row.caseId > cursorId);
      });
    }

    const page = sorted.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      sorted.length > limit && last
        ? cursorOf({
            signature,
            id: last.row.caseId,
            value: sortKeyOf(last),
          })
        : null;
    return {
      data: page.map((item) => item.row),
      meta: {
        nextCursor,
        limit,
        hasMore: nextCursor !== null,
        total: viewFiltered.length,
        viewCounts,
      },
    };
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
