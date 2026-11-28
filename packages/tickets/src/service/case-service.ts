import { type CoreConfig, defaultConfig } from '../config/index.js';
import type { DecideContext } from '../core/context.js';
import { decide } from '../core/decide.js';
import { replay } from '../core/evolve.js';
import { tick } from '../core/tick.js';
import type { ArbioDataSource } from '../data/source.js';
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
import { isTerminal } from '../domain/status.js';
import { assessBuildingScope, proposeBuildingIncident } from '../incidents/candidates.js';
import { planCleaningForReservationChange } from '../jobs/cleaning-rules.js';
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

/**
 * Application service: load → decide → append, plus the side effects that cross aggregates
 * (cleaning plan, incidents). No HTTP, no database: ports are injected.
 */
export class CaseService {
  readonly #deps: CaseServiceDeps;
  readonly #config: CoreConfig;
  readonly #byExtraction = new Map<string, string>();
  readonly #byDedupeKey = new Map<string, string>();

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

  async #apply(command: Command): Promise<Result<CaseResult, DomainError>> {
    const history = await this.#deps.store.load(command.caseId);
    const state = replay(history);
    const decision = decide(command, state, this.#ctx());
    if (!decision.ok) return decision;
    const appended = await this.#append(command.caseId, state?.version ?? 0, decision.value);
    if (!appended.ok) return appended;
    const followUps = await this.#afterEvents(command.caseId, decision.value);
    if (!followUps.ok) return followUps;
    return ok({
      case: followUps.value ?? appended.value,
      events: decision.value,
    });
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
    for (const e of events) {
      if (e.type !== 'ReservationChangeRecorded') continue;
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
    return ok(latest);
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

  async #recordJobChange(caseId: string, change: JobChange, note: string) {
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
    const result = await this.#apply({
      type: 'RecordJobChange',
      caseId,
      actor: SYSTEM_ACTOR,
      jobId: change.job.jobId,
      change: kind,
      scheduledDate: change.job.scheduledDate,
      scheduledTime: change.job.scheduledTime,
      note,
    });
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
    const existing = this.#byDedupeKey.get(proposal.dedupeKey);
    if (existing) return this.#current(existing);
    const caseId = this.#deps.ids.next('cas');
    const result = await this.#apply({ type: 'OpenProactiveCase', caseId, actor, proposal });
    if (result.ok) this.#byDedupeKey.set(proposal.dedupeKey, caseId);
    return result;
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
    const ids = await this.#deps.store.caseIds();
    const cases = await Promise.all(ids.map((id) => this.get(id)));
    return cases.filter((c): c is Case => c !== null);
  }

  /**
   * Merges a unit case into a building incident: the incident checks the merge rule
   * (same building, shared system, same category), then the child is marked merged.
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
   * HOW_WE_WORK §11.2: if the problem is the building, not the flat, open (or join) the
   * building incident and link every guest in the building now or arriving soon.
   */
  async escalateToBuildingIncident(
    caseId: string,
    actor: Actor,
  ): Promise<Result<{ readonly incident: Case; readonly child: Case }, DomainError>> {
    const c = await this.get(caseId);
    if (!c) return err(domainError('CASE_NOT_FOUND', caseId));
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
    return this.mergeIntoIncident(caseId, incidentId, actor);
  }

  /**
   * Opens a proposed case, or attaches its tasks and warnings to an open case of the same
   * category for the same reservation (e.g. a cleaning conflict on an early check-in case).
   */
  async openOrAttach(
    proposal: ProposedCase,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<Result<CaseResult, DomainError>> {
    if (this.#byDedupeKey.has(proposal.dedupeKey)) return this.openProactive(proposal, actor);
    const reservationIds = new Set(proposal.affectedReservations.map((r) => r.reservationId));
    const target = (await this.list()).find(
      (c) =>
        !isTerminal(c.status) &&
        c.category === proposal.category &&
        c.refs.reservationIds.some((r) => reservationIds.has(r)),
    );
    if (!target) return this.openProactive(proposal, actor);
    this.#byDedupeKey.set(proposal.dedupeKey, target.id);
    let last: Result<CaseResult, DomainError> = ok({ case: target, events: [] });
    for (const task of proposal.tasks) {
      last = await this.#apply({ type: 'AddTask', caseId: target.id, actor, task });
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
    return last;
  }

  /** Runs time-based rules on every case that is not closed, cancelled or merged. */
  async tickAll(): Promise<readonly CaseEvent[]> {
    const now = this.#deps.clock.now();
    const produced: CaseEvent[] = [];
    for (const c of await this.list()) {
      if (isTerminal(c.status)) continue;
      const events = tick(now, c, this.#deps.data, { ids: this.#deps.ids, config: this.#config });
      if (events.length === 0) continue;
      const appended = await this.#deps.store.append(c.id, c.version, events);
      if (appended.ok) produced.push(...events);
    }
    return produced;
  }
}
