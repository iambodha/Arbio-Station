import { type CoreConfig, defaultConfig } from '../config/index.js';
import type { DecideContext } from '../core/context.js';
import { decide } from '../core/decide.js';
import { replay } from '../core/evolve.js';
import { sameData } from '../core/same.js';
import { tick } from '../core/tick.js';
import { childCaseRef, parentSummaryOf } from '../core/tree.js';
import type { ArbioDataSource } from '../data/source.js';
import { detectCleaningConflicts } from '../detectors/cleaning-conflict.js';
import type { Case } from '../domain/case.js';
import {
  type Command,
  type CommandInput,
  CommandSchema,
  type ProposedCase,
} from '../domain/commands.js';
import { type Actor, SYSTEM_ACTOR } from '../domain/common.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { CaseEvent } from '../domain/events.js';
import { GuestCaseInputSchema } from '../domain/guest-case.js';
import { StaffCaseInputSchema } from '../domain/staff-case.js';
import { isTerminal } from '../domain/status.js';
import {
  assessBuildingScope,
  proposeBuildingIncident,
  proposeIncidentChildCase,
} from '../incidents/candidates.js';
import { planCleaningForReservationChange } from '../jobs/cleaning-rules.js';
import { StandardJobTypeSchema } from '../jobs/job.js';
import type { InMemoryJobPlan, JobChange } from '../jobs/job-plan.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';
import type { Clock } from '../shared/time.js';
import type { EventStore } from './event-store.js';

export interface CaseServiceDeps {
  readonly store: EventStore;
  readonly data: ArbioDataSource;
  readonly jobPlan: InMemoryJobPlan;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly config?: CoreConfig;
}

export interface CaseResult {
  readonly case: Case;
  readonly events: readonly CaseEvent[];
}

/** A building incident and one of its live child cases. */
export interface IncidentLink {
  readonly incident: Case;
  readonly child: Case;
  /** Proactive child cases opened for other affected guests (e.g. an arriving guest). */
  readonly proactiveChildIds: readonly string[];
}

interface ApplyOptions {
  /** Process-manager depth: child ↔ parent syncs stop after MAX_SYNC_DEPTH hops. */
  readonly depth?: number;
  /** Stamped on events a system follow-up writes for an action a human approved. */
  readonly approvedBy?: string | null;
}

/** Syncs are idempotent and converge in two hops; this only guards against a bug looping. */
const MAX_SYNC_DEPTH = 6;

/**
 * Application service: load → decide → append, plus the side effects that cross aggregates
 * (cleaning plan, incidents). No HTTP, no database: ports are injected.
 *
 * It is also the process manager of the ticket tree: after every change to a child case it
 * writes SyncChildTicket on the parent incident, and after every change to an incident it
 * writes SyncParentTicket on each live child. Both are no-ops when nothing changed, so the
 * syncs cannot loop.
 */
export class CaseService {
  readonly #deps: CaseServiceDeps;
  readonly #config: CoreConfig;
  readonly #byExtraction = new Map<string, string>();
  readonly #byDedupeKey = new Map<string, string>();
  #indexed = false;

  constructor(deps: CaseServiceDeps) {
    this.#deps = deps;
    this.#config = deps.config ?? defaultConfig;
  }

  get data(): ArbioDataSource {
    return this.#deps.data;
  }

  get jobPlan(): InMemoryJobPlan {
    return this.#deps.jobPlan;
  }

  get config(): CoreConfig {
    return this.#config;
  }

  #ctx(): DecideContext {
    return {
      clock: this.#deps.clock,
      ids: this.#deps.ids,
      data: this.#deps.data,
      jobs: this.#deps.jobPlan.snapshot(),
      config: this.#config,
    };
  }

  /** Validates a command at the boundary and applies it. */
  async execute(input: CommandInput): Promise<Result<CaseResult, DomainError>> {
    const parsed = CommandSchema.safeParse(input);
    if (!parsed.success) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      );
    }
    return this.#apply(parsed.data);
  }

  async #apply(
    command: Command,
    opts: ApplyOptions = {},
  ): Promise<Result<CaseResult, DomainError>> {
    const history = await this.#deps.store.load(command.caseId);
    const state = replay(history);
    const decision = decide(command, state, this.#ctx());
    if (!decision.ok) return decision;
    const approvedBy = opts.approvedBy ?? null;
    const events = approvedBy
      ? decision.value.map((e) => (e.approvedBy ? e : { ...e, approvedBy }))
      : decision.value;
    const appended = await this.#append(command.caseId, state?.version ?? 0, events);
    if (!appended.ok) return appended;
    if (events.length === 0) return ok({ case: appended.value, events });
    const followUps = await this.#afterEvents(command.caseId, events);
    if (!followUps.ok) return followUps;
    const synced = await this.#propagate(command.caseId, opts.depth ?? 0);
    if (!synced.ok) return synced;
    return ok({ case: (await this.get(command.caseId)) ?? appended.value, events });
  }

  /**
   * Ticket tree process manager. Child → parent: a fresh ChildRef on the incident. Parent →
   * children: a fresh ParentSummary on every live child. Skipped when the copy is current.
   */
  async #propagate(caseId: string, depth: number): Promise<Result<void, DomainError>> {
    if (depth >= MAX_SYNC_DEPTH) return ok(undefined);
    const c = await this.get(caseId);
    if (!c) return ok(undefined);
    if (c.parentId) {
      const parent = await this.get(c.parentId);
      const ref = childCaseRef(c);
      const stored = parent?.childCases.find((x) => x.id === c.id);
      if (parent?.childCaseIds.includes(c.id) && !(stored && sameData(stored, ref))) {
        const r = await this.#apply(
          { type: 'SyncChildTicket', caseId: parent.id, actor: SYSTEM_ACTOR, child: ref },
          { depth: depth + 1 },
        );
        if (!r.ok) return r;
      }
    }
    for (const childId of c.childCaseIds) {
      const [parent, child] = [await this.get(caseId), await this.get(childId)];
      if (!parent || !child || child.parentId !== parent.id || child.status === 'merged') continue;
      const summary = parentSummaryOf(parent);
      if (child.parent && sameData(child.parent, summary)) continue;
      const r = await this.#apply(
        { type: 'SyncParentTicket', caseId: child.id, actor: SYSTEM_ACTOR, parent: summary },
        { depth: depth + 1 },
      );
      if (!r.ok) return r;
    }
    return ok(undefined);
  }

  async #append(
    caseId: string,
    expectedVersion: number,
    events: readonly CaseEvent[],
  ): Promise<Result<Case, DomainError>> {
    const result = await this.#deps.store.append(caseId, expectedVersion, events);
    if (!result.ok) return result;
    const state = replay(await this.#deps.store.load(caseId));
    if (!state) return err(domainError('CASE_NOT_FOUND', `No case ${caseId}`));
    return ok(state);
  }

  /** Cross-aggregate effects of new events. Every effect is written back as a case event. */
  async #afterEvents(
    caseId: string,
    events: readonly CaseEvent[],
  ): Promise<Result<Case | null, DomainError>> {
    let latest: Case | null = null;
    let reservationChanged = false;
    for (const e of events) {
      if (e.type === 'ActionExecuted') {
        const created = await this.#createJobFromAction(caseId, e.payload.actionId, e.approvedBy);
        if (!created.ok) return created;
        latest = created.value ?? latest;
      }
      if (e.type !== 'ReservationChangeRecorded') continue;
      reservationChanged = true;
      const steps = planCleaningForReservationChange(
        e.payload.change,
        this.#deps.data,
        this.#deps.jobPlan.snapshot(),
      );
      for (const step of steps) {
        const change = await this.#applyCleaningStep(step);
        if (!change.ok) return change;
        const recorded = await this.#recordJobChange(caseId, change.value, step.reason);
        if (!recorded.ok) return recorded;
        latest = recorded.value;
      }
    }
    if (reservationChanged) {
      const conflicts = await this.runCleaningConflicts();
      if (!conflicts.ok) return conflicts;
      latest = (await this.get(caseId)) ?? latest;
    }
    return ok(latest);
  }

  /**
   * create_job actions put a job into the cleaning and repair plan and link it to the case.
   * The follow-up events carry the human who approved the action (approvedBy).
   */
  async #createJobFromAction(
    caseId: string,
    actionId: string,
    approvedBy: string | null,
  ): Promise<Result<Case | null, DomainError>> {
    const c = await this.get(caseId);
    const action = c?.actions.find((a) => a.id === actionId);
    if (!c || action?.type !== 'create_job') return ok(null);
    const p = action.params;
    const parsed = StandardJobTypeSchema.safeParse(p.jobType);
    const unitId = typeof p.unitId === 'string' ? p.unitId : c.refs.unitIds[0];
    if (!parsed.success || !unitId) {
      return err(domainError('VALIDATION_FAILED', 'create_job needs params.jobType and a unit'));
    }
    const created = await this.#deps.jobPlan.create({
      unitId,
      reservationId: typeof p.reservationId === 'string' ? p.reservationId : null,
      type: parsed.data,
      name: typeof p.name === 'string' ? p.name : action.reason,
      description: action.reason,
      priority: c.priority,
      dueDate:
        typeof p.dueDate === 'string'
          ? p.dueDate
          : this.#deps.clock.now().toISOString().slice(0, 10),
      ...(typeof p.scheduledDate === 'string' ? { scheduledDate: p.scheduledDate } : {}),
      ...(typeof p.scheduledTime === 'string' ? { scheduledTime: p.scheduledTime } : {}),
    });
    if (!created.ok) return created;
    const linked = await this.#apply(
      { type: 'LinkJob', caseId, actor: SYSTEM_ACTOR, jobId: created.value.job.jobId },
      { approvedBy },
    );
    if (!linked.ok) return linked;
    return this.#recordJobChange(
      caseId,
      created.value,
      `Created from action ${actionId}`,
      approvedBy,
    );
  }

  async #applyCleaningStep(
    step: ReturnType<typeof planCleaningForReservationChange>[number],
  ): Promise<Result<JobChange, DomainError>> {
    const plan = this.#deps.jobPlan;
    switch (step.op) {
      case 'reschedule':
        return plan.reschedule(step.jobId, step, step.reason);
      case 'cancel':
        return plan.cancel(step.jobId, step.reason);
      case 'create_departure_cleaning':
        return plan.create({
          unitId: step.unitId,
          reservationId: step.reservationId,
          type: 'departure_cleaning',
          name: `Departure clean ${this.#deps.data.unit(step.unitId)?.profile.name ?? step.unitId}`,
          description: step.reason,
          priority: 'medium',
          dueDate: step.scheduledDate,
          scheduledDate: step.scheduledDate,
          scheduledTime: step.scheduledTime,
        });
    }
  }

  async #recordJobChange(
    caseId: string,
    change: JobChange,
    note: string,
    approvedBy: string | null = null,
  ) {
    const e = change.event;
    const kind =
      e.type === 'JobCreated'
        ? 'created'
        : e.type === 'JobRescheduled'
          ? 'rescheduled'
          : e.type === 'JobCancelled'
            ? 'cancelled'
            : e.type === 'JobFinished'
              ? 'finished'
              : 'reassigned';
    const result = await this.#apply(
      {
        type: 'RecordJobChange',
        caseId,
        actor: SYSTEM_ACTOR,
        jobId: change.job.jobId,
        change: kind,
        scheduledDate: change.job.scheduledDate,
        scheduledTime: change.job.scheduledTime,
        note,
      },
      { approvedBy },
    );
    return result.ok ? ok(result.value.case) : result;
  }

  /** Opens a case from the extraction step. Idempotent per extractionId. */
  async openFromGuestCase(raw: unknown, actor: Actor): Promise<Result<CaseResult, DomainError>> {
    const parsed = GuestCaseInputSchema.safeParse(raw);
    if (!parsed.success) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      );
    }
    await this.#indexes();
    const existing = this.#byExtraction.get(parsed.data.extractionId);
    if (existing) return this.#current(existing);
    const caseId = this.#deps.ids.next('cas');
    const result = await this.#apply({
      type: 'OpenCaseFromGuestCase',
      caseId,
      actor,
      guestCase: parsed.data,
    });
    if (result.ok) this.#byExtraction.set(parsed.data.extractionId, caseId);
    return result;
  }

  /** Opens a case proposed by a detector. Idempotent per dedupeKey. */
  async openProactive(
    proposal: ProposedCase,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<Result<CaseResult, DomainError>> {
    await this.#indexes();
    const existing = this.#byDedupeKey.get(proposal.dedupeKey);
    if (existing) return this.#current(existing);
    const caseId = this.#deps.ids.next('cas');
    const result = await this.#apply({ type: 'OpenProactiveCase', caseId, actor, proposal });
    if (result.ok) this.#byDedupeKey.set(proposal.dedupeKey, caseId);
    return result;
  }

  /** A staff member opens a ticket by hand. Idempotent per requestId (also after a restart). */
  async openStaffCase(
    raw: unknown,
    actor: Actor,
  ): Promise<Result<CaseResult & { readonly duplicate: boolean }, DomainError>> {
    const parsed = StaffCaseInputSchema.safeParse(raw);
    if (!parsed.success) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      );
    }
    await this.#indexes();
    const key = `staff:${parsed.data.requestId}`;
    const existing = this.#byDedupeKey.get(key);
    if (existing) {
      const current = await this.#current(existing);
      return current.ok ? ok({ ...current.value, duplicate: true }) : current;
    }
    const caseId = this.#deps.ids.next('cas');
    const result = await this.#apply({ type: 'OpenStaffCase', caseId, actor, ticket: parsed.data });
    if (!result.ok) return result;
    this.#byDedupeKey.set(key, caseId);
    return ok({ ...result.value, duplicate: false });
  }

  /**
   * The dedupe maps (extractionId → case, dedupeKey → case) are rebuilt from the event store
   * once per service, so a replayed extraction or finding never opens a second case after a
   * restart (INTEGRATION_ANALYSIS §7.3 #9).
   */
  async #indexes(): Promise<void> {
    if (this.#indexed) return;
    this.#indexed = true;
    for (const c of await this.list()) {
      for (const r of c.factsHistory) {
        if (!this.#byExtraction.has(r.extractionId)) this.#byExtraction.set(r.extractionId, c.id);
      }
      const key = c.origin.dedupeKey;
      if (key && !this.#byDedupeKey.has(key)) this.#byDedupeKey.set(key, c.id);
    }
  }

  async #current(caseId: string): Promise<Result<CaseResult, DomainError>> {
    const state = await this.get(caseId);
    return state ? ok({ case: state, events: [] }) : err(domainError('CASE_NOT_FOUND', caseId));
  }

  async get(caseId: string): Promise<Case | null> {
    return replay(await this.#deps.store.load(caseId));
  }

  async history(caseId: string): Promise<readonly CaseEvent[]> {
    return this.#deps.store.load(caseId);
  }

  async list(): Promise<readonly Case[]> {
    const ids = await this.#deps.store.streamIds();
    const cases = await Promise.all(ids.map((id) => this.get(id)));
    return cases.filter((c): c is Case => c !== null);
  }

  /**
   * TRUE DUPLICATES ONLY. Merges a case into a building incident: the incident checks the
   * merge rule (same building, shared system, same category), then the case becomes terminal
   * 'merged'. A guest's own problem under an incident is a live child: use attachToIncident.
   */
  async mergeIntoIncident(
    childId: string,
    incidentId: string,
    actor: Actor,
  ): Promise<Result<{ readonly incident: Case; readonly child: Case }, DomainError>> {
    const child = await this.get(childId);
    if (!child) return err(domainError('CASE_NOT_FOUND', childId));
    const attached = await this.#apply({
      type: 'AttachChildCase',
      caseId: incidentId,
      actor,
      childCaseId: childId,
      childCategory: child.category,
      reservations: child.affectedReservations.map((r) => ({
        ...r,
        relation: 'reporter' as const,
      })),
      unitIds: [...child.refs.unitIds],
      conversationIds: [...child.linkedConversationIds],
    });
    if (!attached.ok) return attached;
    const merged = await this.#apply({
      type: 'MergeIntoIncident',
      caseId: childId,
      actor,
      incidentId,
    });
    if (!merged.ok) return merged;
    return ok({ incident: attached.value.case, child: merged.value.case });
  }

  /**
   * Makes a case a LIVE child of a building incident. The incident checks the rule (same
   * building, shared system, same category) and records the child; the child records its
   * parent and stays open with its own owner and nextActor. The process manager then keeps
   * both copies (ChildRef, ParentSummary) current.
   */
  async attachToIncident(
    childId: string,
    incidentId: string,
    actor: Actor,
  ): Promise<Result<{ readonly incident: Case; readonly child: Case }, DomainError>> {
    const child = await this.get(childId);
    if (!child) return err(domainError('CASE_NOT_FOUND', childId));
    if (!(await this.get(incidentId))) return err(domainError('CASE_NOT_FOUND', incidentId));
    const attached = await this.#apply({
      type: 'AttachChildCase',
      caseId: incidentId,
      actor,
      childCaseId: childId,
      childCategory: child.category,
      reservations: [...child.affectedReservations],
      unitIds: [...child.refs.unitIds],
      conversationIds: [...child.linkedConversationIds],
    });
    if (!attached.ok) return attached;
    const linked = await this.#apply({
      type: 'AttachToIncident',
      caseId: childId,
      actor,
      incidentId,
    });
    if (!linked.ok) return linked;
    const [incident, latest] = [await this.get(incidentId), await this.get(childId)];
    if (!incident || !latest) return err(domainError('CASE_NOT_FOUND', incidentId));
    return ok({ incident, child: latest });
  }

  /**
   * HOW_WE_WORK §11.2: if the problem is the building, not the flat, open (or join) the
   * building incident. The reporting case becomes a live child; every other guest in the
   * building now or arriving soon gets a proactive live child case (Guest Communication), so
   * each guest is told what applies to them. A proactive child for the same guest becomes a
   * duplicate of the guest's own report and is merged.
   */
  async escalateToBuildingIncident(
    caseId: string,
    actor: Actor,
  ): Promise<Result<IncidentLink, DomainError>> {
    const c = await this.get(caseId);
    if (!c) return err(domainError('CASE_NOT_FOUND', caseId));
    if (c.parentId && c.status !== 'merged') {
      const incident = await this.get(c.parentId);
      if (incident) return ok({ incident, child: c, proactiveChildIds: [] });
    }
    const assessment = assessBuildingScope(c, this.#deps.data, this.#config);
    if (!assessment) {
      return err(
        domainError(
          'MERGE_NOT_ALLOWED',
          `No shared building system for ${c.category} in ${c.refs.buildingId}`,
        ),
      );
    }
    const existing = (await this.list()).find(
      (x) =>
        x.scope === 'building' &&
        !isTerminal(x.status) &&
        x.refs.buildingId === assessment.buildingId &&
        x.category === assessment.category,
    );
    let incidentId = existing?.id;
    if (!incidentId) {
      const proposal = proposeBuildingIncident(
        assessment,
        [c],
        this.#deps.data,
        this.#deps.clock.now(),
        this.#config,
      );
      const opened = await this.openProactive(proposal, actor);
      if (!opened.ok) return opened;
      incidentId = opened.value.case.id;
    }
    const attached = await this.attachToIncident(caseId, incidentId, actor);
    if (!attached.ok) return attached;
    const merged = await this.#mergeProactiveDuplicates(incidentId, attached.value.child, actor);
    if (!merged.ok) return merged;
    const proactive = await this.#openProactiveChildren(incidentId, actor);
    if (!proactive.ok) return proactive;
    const [incident, child] = [await this.get(incidentId), await this.get(caseId)];
    if (!incident || !child) return err(domainError('CASE_NOT_FOUND', incidentId));
    return ok({ incident, child, proactiveChildIds: proactive.value });
  }

  async #liveChildren(incident: Case): Promise<readonly Case[]> {
    const children = await Promise.all(incident.childCaseIds.map((id) => this.get(id)));
    return children.filter(
      (x): x is Case => x !== null && x.parentId === incident.id && x.status !== 'merged',
    );
  }

  /** A guest's own report replaces the proactive child opened for them earlier (duplicate). */
  async #mergeProactiveDuplicates(
    incidentId: string,
    report: Case,
    actor: Actor,
  ): Promise<Result<void, DomainError>> {
    const incident = await this.get(incidentId);
    if (!incident) return err(domainError('CASE_NOT_FOUND', incidentId));
    const mine = new Set(report.refs.reservationIds);
    for (const child of await this.#liveChildren(incident)) {
      const duplicate =
        child.id !== report.id &&
        child.origin.detector === 'building_incident_child' &&
        !isTerminal(child.status) &&
        child.refs.reservationIds.some((r) => mine.has(r));
      if (!duplicate) continue;
      const r = await this.#apply({
        type: 'MergeIntoIncident',
        caseId: child.id,
        actor,
        incidentId,
      });
      if (!r.ok) return r;
    }
    return ok(undefined);
  }

  /** Every affected guest without a live child case gets a proactive one. */
  async #openProactiveChildren(
    incidentId: string,
    actor: Actor,
  ): Promise<Result<readonly string[], DomainError>> {
    const incident = await this.get(incidentId);
    if (!incident) return err(domainError('CASE_NOT_FOUND', incidentId));
    const covered = new Set(
      (await this.#liveChildren(incident)).flatMap((ch) => ch.refs.reservationIds),
    );
    const opened: string[] = [];
    for (const guest of incident.affectedReservations) {
      if (covered.has(guest.reservationId)) continue;
      const proposal = proposeIncidentChildCase(incident, guest, this.#deps.data);
      const child = await this.openProactive(proposal, actor);
      if (!child.ok) return child;
      const attached = await this.attachToIncident(child.value.case.id, incidentId, actor);
      if (!attached.ok) return attached;
      opened.push(child.value.case.id);
    }
    return ok(opened);
  }

  /**
   * Opens a proposed case, or attaches its tasks, warnings and ETA to an open case for the
   * same reservation (same category first). A cleaning conflict for an arriving guest lands
   * on that guest's early check-in case instead of opening a second case.
   */
  async openOrAttach(
    proposal: ProposedCase,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<Result<CaseResult, DomainError>> {
    await this.#indexes();
    if (this.#byDedupeKey.has(proposal.dedupeKey)) return this.openProactive(proposal, actor);
    const reservationIds = new Set(proposal.affectedReservations.map((r) => r.reservationId));
    // Incidents and their live child cases are not targets: they track one building problem.
    const open = (await this.list()).filter(
      (c) =>
        !isTerminal(c.status) &&
        c.scope !== 'building' &&
        c.parentId === null &&
        c.refs.reservationIds.some((r) => reservationIds.has(r)),
    );
    const ownCase = (c: Case) =>
      c.affectedReservations.some(
        (r) => r.relation === 'reporter' && reservationIds.has(r.reservationId),
      );
    // A guest request (late check-out, baby cot, …) is its own ticket: it never lands on the
    // guest's heating or repair ticket. It only joins an open request ticket of the same kind.
    const isRequest = proposal.detector === 'guest_request';
    const target = isRequest
      ? open.find((c) => c.origin.detector === 'guest_request' && c.title === proposal.title)
      : (open.find((c) => c.category === proposal.category) ?? open.find(ownCase) ?? open[0]);
    if (!target) return this.openProactive(proposal, actor);
    this.#byDedupeKey.set(proposal.dedupeKey, target.id);
    let last: Result<CaseResult, DomainError> = ok({ case: target, events: [] });
    for (const subticket of proposal.subtickets) {
      last = await this.#apply({ type: 'OpenSubticket', caseId: target.id, actor, subticket });
      if (!last.ok) return last;
    }
    for (const w of proposal.warnings) {
      last = await this.#apply({ type: 'RaiseWarning', caseId: target.id, actor, ...w });
      if (!last.ok) return last;
    }
    for (const text of proposal.notes) {
      last = await this.#apply({ type: 'AddInternalNote', caseId: target.id, actor, text });
      if (!last.ok) return last;
    }
    if (proposal.expectedResolutionAt) {
      last = await this.#apply({
        type: 'SetExpectedResolution',
        caseId: target.id,
        actor,
        at: proposal.expectedResolutionAt,
        precision: 'time',
        waitingReason: proposal.waitingReason,
        reason: proposal.title,
      });
    }
    return last;
  }

  /** Re-checks the cleaning plan against stays and opens or attaches conflict tasks. */
  async runCleaningConflicts(
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<Result<readonly Case[], DomainError>> {
    await this.#indexes();
    const cases = await this.list();
    const proposals = detectCleaningConflicts({
      data: this.#deps.data,
      jobs: this.#deps.jobPlan.snapshot(),
      changes: cases.flatMap((c) => c.reservationChanges),
      now: this.#deps.clock.now(),
      config: this.#config,
    });
    const touched: Case[] = [];
    for (const p of proposals) {
      if (this.#byDedupeKey.has(p.dedupeKey)) continue;
      const r = await this.openOrAttach(p, actor);
      if (!r.ok) return r;
      touched.push(r.value.case);
    }
    return ok(touched);
  }

  /** Cases that must hear about a change to this job: linked to it or to its reservation. */
  async #casesForJob(jobId: number, reservationId: string | null): Promise<readonly Case[]> {
    return (await this.list()).filter(
      (c) =>
        !isTerminal(c.status) &&
        (c.linkedJobIds.includes(jobId) ||
          c.subtickets.some((t) => t.jobId === jobId) ||
          (reservationId !== null && c.refs.reservationIds.includes(reservationId))),
    );
  }

  /** A partner moves a job (e.g. "Dario can start only at 12:00"). Recorded on every related case. */
  async rescheduleJob(
    jobId: number,
    to: { readonly scheduledDate: string; readonly scheduledTime: string },
    reason: string,
  ): Promise<Result<readonly Case[], DomainError>> {
    const before = await this.#deps.jobPlan.get(jobId);
    const change = await this.#deps.jobPlan.reschedule(jobId, to, reason);
    if (!change.ok) return change;
    const later =
      before?.scheduledDate !== null &&
      before !== undefined &&
      `${to.scheduledDate}T${to.scheduledTime}` >
        `${before.scheduledDate}T${before.scheduledTime ?? ''}`;
    for (const c of await this.#casesForJob(jobId, change.value.job.reservationId)) {
      const r = await this.#apply({
        type: 'RecordJobChange',
        caseId: c.id,
        actor: SYSTEM_ACTOR,
        jobId,
        change: later ? 'delayed' : 'rescheduled',
        scheduledDate: to.scheduledDate,
        scheduledTime: to.scheduledTime,
        note: reason,
      });
      if (!r.ok) return r;
    }
    return this.runCleaningConflicts();
  }

  /** The cleaner or technician sets a job to finished. A finished job reports a fix; it never confirms one. */
  async markJobFinished(
    jobId: number,
    notes?: string,
  ): Promise<Result<readonly Case[], DomainError>> {
    const change = await this.#deps.jobPlan.markFinished(jobId, notes);
    if (!change.ok) return change;
    const touched: Case[] = [];
    for (const c of await this.#casesForJob(jobId, null)) {
      const r = await this.#recordJobChange(c.id, change.value, notes ?? 'Job finished');
      if (!r.ok) return r;
      touched.push(r.value);
    }
    return ok(touched);
  }

  /**
   * Runs time-based rules on every case that is not closed, cancelled or merged, then keeps
   * the ticket tree in sync. Each case is re-read right before its tick, because syncs from
   * an earlier case in the loop may have changed it.
   */
  async tickAll(): Promise<readonly CaseEvent[]> {
    const now = this.#deps.clock.now();
    const produced: CaseEvent[] = [];
    for (const id of await this.#deps.store.streamIds()) {
      const c = await this.get(id);
      if (!c || isTerminal(c.status)) continue;
      const events = tick(now, c, this.#deps.data, { ids: this.#deps.ids, config: this.#config });
      if (events.length === 0) continue;
      const appended = await this.#deps.store.append(c.id, c.version, events);
      if (!appended.ok) continue;
      produced.push(...events);
      await this.#propagate(c.id, 0);
    }
    return produced;
  }
}
