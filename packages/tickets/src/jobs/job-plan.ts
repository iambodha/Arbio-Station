import type { JobRecord } from '../data/schemas.js';
import type { Priority } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { err, ok, type Result } from '../shared/result.js';
import { type Clock, iso } from '../shared/time.js';
import { DEPARTMENT_OF, type Job, jobFromRecord, type StandardJobType } from './job.js';

/** Every change to the plan is an event, so the plan never silently drifts from the cases. */
export type JobPlanEvent =
  | { readonly type: 'JobCreated'; readonly at: string; readonly job: Job; readonly reason: string }
  | {
      readonly type: 'JobRescheduled';
      readonly at: string;
      readonly jobId: number;
      readonly from: { readonly date: string | null; readonly time: string | null };
      readonly to: { readonly date: string; readonly time: string };
      readonly reason: string;
    }
  | {
      readonly type: 'JobCancelled';
      readonly at: string;
      readonly jobId: number;
      readonly reason: string;
    }
  | {
      readonly type: 'JobFinished';
      readonly at: string;
      readonly jobId: number;
      readonly notes: string | null;
    }
  | {
      readonly type: 'JobReassigned';
      readonly at: string;
      readonly jobId: number;
      readonly from: readonly string[];
      readonly to: readonly string[];
      readonly reason: string;
    };

export interface JobChange {
  readonly job: Job;
  readonly event: JobPlanEvent;
}

export interface CreateJobInput {
  readonly unitId: string;
  readonly reservationId?: string | null;
  /** Closest standard type (HOW_WE_WORK §7.2). */
  readonly type: StandardJobType;
  readonly name: string;
  readonly description: string;
  readonly priority: Priority;
  readonly dueDate: string;
  readonly scheduledDate?: string;
  readonly scheduledTime?: string;
  readonly assignees?: readonly string[];
}

export interface JobFilter {
  readonly unitId?: string;
  readonly reservationId?: string;
  readonly status?: Job['status'];
}

/** Port to Arbio's cleaning and repair plan. */
export interface JobPlan {
  list(filter?: JobFilter): Promise<readonly Job[]>;
  get(jobId: number): Promise<Job | undefined>;
  create(input: CreateJobInput): Promise<Result<JobChange, DomainError>>;
  reschedule(
    jobId: number,
    to: { readonly scheduledDate: string; readonly scheduledTime: string },
    reason: string,
  ): Promise<Result<JobChange, DomainError>>;
  cancel(jobId: number, reason: string): Promise<Result<JobChange, DomainError>>;
  markFinished(jobId: number, notes?: string): Promise<Result<JobChange, DomainError>>;
  reassign(
    jobId: number,
    assignees: readonly string[],
    reason: string,
  ): Promise<Result<JobChange, DomainError>>;
  history(): Promise<readonly JobPlanEvent[]>;
}

/** In-memory plan seeded from cleaning_and_repairs.json. Never writes back to the pack. */
export class InMemoryJobPlan implements JobPlan {
  readonly #jobs = new Map<number, Job>();
  readonly #events: JobPlanEvent[] = [];
  #nextId: number;

  constructor(
    seed: readonly JobRecord[],
    private readonly clock: Clock,
  ) {
    for (const record of seed) this.#jobs.set(record.jobId, jobFromRecord(record));
    this.#nextId = Math.max(0, ...seed.map((r) => r.jobId)) + 1;
  }

  /** Synchronous snapshot for pure functions (decide, detectors). */
  snapshot(): readonly Job[] {
    return [...this.#jobs.values()];
  }

  async list(filter: JobFilter = {}): Promise<readonly Job[]> {
    return this.snapshot().filter(
      (j) =>
        (filter.unitId === undefined || j.unitId === filter.unitId) &&
        (filter.reservationId === undefined || j.reservationId === filter.reservationId) &&
        (filter.status === undefined || j.status === filter.status),
    );
  }

  async get(jobId: number): Promise<Job | undefined> {
    return this.#jobs.get(jobId);
  }

  async create(input: CreateJobInput): Promise<Result<JobChange, DomainError>> {
    const job: Job = {
      jobId: this.#nextId++,
      unitId: input.unitId,
      reservationId: input.reservationId ?? null,
      name: input.name,
      type: input.type,
      department: DEPARTMENT_OF[input.type],
      status: 'not_started',
      scheduledDate: input.scheduledDate ?? null,
      scheduledTime: input.scheduledTime ?? null,
      finishedAt: null,
      assignees: [...(input.assignees ?? [])],
      notes: input.description,
      priority: input.priority,
      dueDate: input.dueDate,
    };
    return ok(
      this.#record(job, { type: 'JobCreated', at: this.#now(), job, reason: input.description }),
    );
  }

  async reschedule(
    jobId: number,
    to: { readonly scheduledDate: string; readonly scheduledTime: string },
    reason: string,
  ): Promise<Result<JobChange, DomainError>> {
    const job = this.#open(jobId);
    if (!job.ok) return job;
    const next = { ...job.value, scheduledDate: to.scheduledDate, scheduledTime: to.scheduledTime };
    return ok(
      this.#record(next, {
        type: 'JobRescheduled',
        at: this.#now(),
        jobId,
        from: { date: job.value.scheduledDate, time: job.value.scheduledTime },
        to: { date: to.scheduledDate, time: to.scheduledTime },
        reason,
      }),
    );
  }

  async cancel(jobId: number, reason: string): Promise<Result<JobChange, DomainError>> {
    const job = this.#open(jobId);
    if (!job.ok) return job;
    return ok(
      this.#record(
        { ...job.value, status: 'cancelled' },
        { type: 'JobCancelled', at: this.#now(), jobId, reason },
      ),
    );
  }

  async markFinished(jobId: number, notes?: string): Promise<Result<JobChange, DomainError>> {
    const job = this.#open(jobId);
    if (!job.ok) return job;
    const at = this.#now();
    return ok(
      this.#record(
        { ...job.value, status: 'finished', finishedAt: at, notes: notes ?? job.value.notes },
        { type: 'JobFinished', at, jobId, notes: notes ?? null },
      ),
    );
  }

  async reassign(
    jobId: number,
    assignees: readonly string[],
    reason: string,
  ): Promise<Result<JobChange, DomainError>> {
    const job = this.#open(jobId);
    if (!job.ok) return job;
    return ok(
      this.#record(
        { ...job.value, assignees: [...assignees] },
        {
          type: 'JobReassigned',
          at: this.#now(),
          jobId,
          from: job.value.assignees,
          to: assignees,
          reason,
        },
      ),
    );
  }

  async history(): Promise<readonly JobPlanEvent[]> {
    return [...this.#events];
  }

  /** Synchronous history (the API persists new entries after every write). */
  historySnapshot(): readonly JobPlanEvent[] {
    return [...this.#events];
  }

  /**
   * Re-applies a recorded plan event after a restart (the API keeps them on the station
   * stream), so jobs created by actions and every move survive. Unknown jobs are skipped.
   */
  restore(event: JobPlanEvent): void {
    if (event.type === 'JobCreated') {
      this.#jobs.set(event.job.jobId, event.job);
      this.#nextId = Math.max(this.#nextId, event.job.jobId + 1);
      this.#events.push(event);
      return;
    }
    const job = this.#jobs.get(event.jobId);
    if (!job) return;
    const next: Job =
      event.type === 'JobRescheduled'
        ? { ...job, scheduledDate: event.to.date, scheduledTime: event.to.time }
        : event.type === 'JobCancelled'
          ? { ...job, status: 'cancelled' }
          : event.type === 'JobFinished'
            ? {
                ...job,
                status: 'finished',
                finishedAt: event.at,
                notes: event.notes ?? job.notes,
              }
            : { ...job, assignees: [...event.to] };
    this.#jobs.set(job.jobId, next);
    this.#events.push(event);
  }

  #now(): string {
    return iso(this.clock.now());
  }

  #open(jobId: number): Result<Job, DomainError> {
    const job = this.#jobs.get(jobId);
    if (!job) return err(domainError('UNKNOWN_JOB', `No job ${jobId}`));
    if (job.status !== 'not_started') {
      return err(domainError('VALIDATION_FAILED', `Job ${jobId} is ${job.status}`));
    }
    return ok(job);
  }

  #record(job: Job, event: JobPlanEvent): JobChange {
    this.#jobs.set(job.jobId, job);
    this.#events.push(event);
    return { job, event };
  }
}
