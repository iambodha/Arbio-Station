import { createHash } from 'node:crypto';
import type { Notifier, OutboundMessage } from '@arbio-station/notify';
import {
  type Actor,
  type ArbioDataSource,
  applyOccupancyChanges,
  assessPriority,
  backupAccessGate,
  backupKeyBoxCodes,
  bindNewTicket,
  buildDecisionCards,
  type Case,
  type CaseEvent,
  CaseService,
  type Clock,
  CODE_RELEASE_ACTIONS,
  type CommandInput,
  type CoreConfig,
  checkGuestRequest,
  checkRepair,
  createRulePlanner,
  GUEST_REQUEST_KINDS,
  type DecisionCard,
  DecisionSchema,
  type DomainError,
  defaultConfig,
  domainError,
  type ExternalEventInput,
  ExternalEventInputSchema,
  err,
  type GuestCaseInput,
  GuestCaseInputSchema,
  type GuestView,
  type IdGenerator,
  InMemoryJobPlan,
  type Intent,
  IntentSchema,
  intentFactCommands,
  isConsentSatisfied,
  isTerminal,
  type JobPlanEvent,
  JobPlanEventSchema,
  type LearningCommandInput,
  type LearningEvent,
  LearningService,
  type LearningState,
  mapIntent,
  type NotificationAttempt,
  newTicketOf,
  type OccupancyChange,
  ok,
  type Planner,
  type PlannerInput,
  type PlannerTrigger,
  type Proposal,
  type Result,
  type RequestCheck,
  type RequestDetails,
  reassessOnOccupancyChange,
  redactForEvent,
  requestRunsOnItsOwn,
  rootTicketOf,
  runDecision,
  STATION_STREAM_ID,
  type StaffActor,
  type StationEvent,
  type StationEventType,
  SYSTEM_ACTOR,
  stationEvent,
  stepsToCommands,
  toGuestView,
  validateOccupancyChange,
} from '@arbio-station/tickets';
import { z } from 'zod';
import type { GuestActor } from '../context.js';
import type { Db } from '../db/client.js';
import { findIntake, type IntakeKind, recordIntake } from '../db/intake-log.js';
import type { Logger } from '../logging/logger.js';
import {
  createCaseEventStore,
  createDomainEventStore,
  createLearningEventStore,
  createStationEventStore,
  type PostgresEventStore,
} from '../store/postgres-event-store.js';
import type { EventBus } from '../stream/bus.js';
import { denialsOf } from './errors.js';
import { isRefiningPlanner } from './gemini-planner.js';
import { project } from './projector.js';

/** A cleaning-plan change from a partner (job id, new date and time, short reason). */
export const JobChangeSchema = z.strictObject({
  jobId: z.number().int().positive(),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scheduledTime: z.string().regex(/^\d{2}:\d{2}$/),
  reason: z.string().min(1).max(500),
});
export type JobChange = z.infer<typeof JobChangeSchema>;

export interface StationDeps {
  /** Events, read tables and the intake log. */
  readonly db: Db;
  /** Arbio's data pack (read-only). Occupancy changes are an overlay on top. */
  readonly pack: ArbioDataSource;
  /** Business time (a simulated clock in demo mode). */
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly bus: EventBus;
  readonly logger: Logger;
  readonly planner?: Planner;
  /** Base config; approved policy versions (learning) are applied on top. */
  readonly baseConfig?: CoreConfig;
  /** Outbound notifications (guest status changes, urgent tickets, handovers). */
  readonly notifications?: NotificationOptions;
  /** Ties uploaded attachments to a ticket (only ones not tied yet); returns what it tied. */
  readonly attachments?: {
    claim(
      ids: readonly string[],
      ticketId: string,
    ): Promise<
      readonly {
        readonly attachmentId: string;
        readonly kind: 'photo' | 'file';
        readonly contentType: string;
        readonly sizeBytes: number;
      }[]
    >;
  };
}

export interface NotificationOptions {
  readonly notifier: Notifier;
  readonly staffAlertEmails: readonly string[];
  /** Origin for links in messages (no tokens in links). */
  readonly publicBaseUrl: string;
}

/** A guest status change seen by the reactor, waiting for delivery. */
interface Outgoing {
  readonly caseId: string;
  readonly message: OutboundMessage | null;
  readonly attempt: Omit<NotificationAttempt, 'delivered' | 'reason' | 'channel'>;
}

export interface IntakeResult {
  /** The ticket the input landed on (null: nothing to do, e.g. an unrelated device event). */
  readonly ticketId: string | null;
  readonly duplicate: boolean;
  readonly proposalIds: readonly string[];
}

/** What a client sends to POST /decisions for one card; the server fills the rest. */
export const DecisionRequestSchema = z.strictObject({
  cardId: z.string().min(1).max(200),
  outcome: z.enum(['confirm', 'choose_alternative', 'edit', 'reject']),
  optionId: z.string().min(1).max(200).optional(),
  edits: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(200),
        from: z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
        to: z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
      }),
    )
    .max(20)
    .optional(),
  reason: z.string().max(1000).optional(),
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

export type DecisionOutcome =
  | {
      readonly cardId: string;
      readonly ok: true;
      readonly decisionId: string;
      readonly ticketId: string;
      /** Commands the core refused by policy (e.g. an approval outside your authority). */
      readonly denials: readonly { readonly rule: string; readonly reason: string }[];
    }
  | {
      readonly cardId: string;
      readonly ok: false;
      readonly error: { readonly code: string; readonly message: string };
    };

export interface GuestStatus {
  readonly reservationId: string;
  readonly tickets: readonly GuestView[];
  /** A backup code a person approved for this reservation, waiting to be shown. */
  readonly backupCodeReady: boolean;
}

export type BackupCodeRelease =
  | {
      readonly released: true;
      /** Shown to the guest once; never stored or logged. */
      readonly codes: readonly {
        readonly kind: 'key_box' | 'smart_lock_code';
        /** The slc-… id, or the source that states the key box code. */
        readonly resourceId: string;
        readonly lockId: string | null;
        readonly code: string;
        readonly validUntil: string | null;
      }[];
    }
  | {
      readonly released: false;
      readonly denied: { readonly rule: string; readonly reason: string };
    };

const EXTRACTION_BOT: Actor = { source: 'bot', botId: 'extraction' };

const validation = (issues: readonly z.core.$ZodIssue[]): DomainError =>
  domainError(
    'VALIDATION_FAILED',
    issues
      .slice(0, 10)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; '),
  );

/** The staff directory as the actors whose cards count as "waiting for approval". */
const approversOf = (config: CoreConfig): StaffActor[] =>
  config.staff.map((m) => ({
    source: 'staff' as const,
    staffId: m.staffId,
    team: m.team,
    roles: [...m.roles],
  }));

/** What a proposal would do, for comparing two proposals (kinds, actions, guests). */
const signatureOf = (p: Proposal): string =>
  JSON.stringify(
    p.steps.map((st) =>
      st.kind === 'propose_action'
        ? [st.kind, st.actionType, st.params.reservationId ?? null]
        : st.kind === 'guest_message'
          ? [st.kind, st.templateKey, st.reservationId]
          : [st.kind],
    ),
  );

/**
 * True when the ticket already has the same undecided proposal, or the same action is already
 * proposed or approved for that guest (e.g. the guest asks twice for the backup code).
 */
const duplicateOf = (ticket: Case, proposal: Proposal): boolean => {
  const decided = new Set(
    ticket.decisions.flatMap((d) => (d.subject.kind === 'proposal' ? [d.subject.proposalId] : [])),
  );
  const signature = signatureOf(proposal);
  if (ticket.proposals.some((p) => !decided.has(p.id) && signatureOf(p) === signature)) return true;
  const actions = proposal.steps.filter((st) => st.kind === 'propose_action');
  return (
    actions.length > 0 &&
    actions.every((st) =>
      ticket.actions.some(
        (a) =>
          a.type === st.actionType &&
          (a.state === 'proposed' || a.state === 'approved') &&
          (a.params.reservationId ?? null) === (st.params.reservationId ?? null),
      ),
    )
  );
};

/**
 * The station: the tickets core (CaseService, LearningService, the planner) on top of the
 * Postgres event store, plus the projector that keeps the read tables and /stream current.
 *
 * - Every write runs under one in-process lock: commands, process-manager syncs and the
 *   projection never interleave (single API process; the event store's optimistic
 *   concurrency still guards the streams).
 * - After every write the projector runs, and only then are /stream notices published, so a
 *   client that refetches on a notice reads the new state.
 * - Proposals are recorded, never executed: a person decides on the card. Without a person,
 *   only safe_auto actions run, and one_tap actions once a person approved them.
 */
export class Station {
  readonly #deps: StationDeps;
  readonly #cases: PostgresEventStore<CaseEvent>;
  readonly #all: ReturnType<typeof createDomainEventStore>;
  readonly #learning: LearningService;
  readonly #jobPlan: InMemoryJobPlan;
  readonly #planner: Planner;
  readonly #station: PostgresEventStore<StationEvent>;
  #stationVersion = 0;
  /** Refs of occupancy changes already recorded (external event ids, executed actions). */
  readonly #occupancyRefs = new Set<string>();
  /** Events up to here were scanned for executed moves and extensions. */
  #scanPosition = 0;
  #changes: OccupancyChange[] = [];
  #data: ArbioDataSource;
  #queue: Promise<unknown> = Promise.resolve();
  /** Job plan history entries already persisted on the station stream (JobPlanChanged). */
  #jobEventsRecorded = 0;
  /** Reactor: events up to here were looked at for notifications. */
  #reactPosition = 0;
  /** Reactor: the guest-facing status each guest last saw, per `${caseId}|${reservationId}`. */
  readonly #guestSeen = new Map<string, string>();
  /** Deliveries in flight (tests await them with idle()). */
  #deliveries: Promise<unknown> = Promise.resolve();
  #conversationSeq = 0;

  private constructor(deps: StationDeps) {
    this.#deps = deps;
    this.#cases = createCaseEventStore(deps.db, { clock: deps.clock });
    this.#all = createDomainEventStore(deps.db, { clock: deps.clock });
    this.#station = createStationEventStore(deps.db, { clock: deps.clock });
    this.#learning = new LearningService({
      store: createLearningEventStore(deps.db, { clock: deps.clock }),
      clock: deps.clock,
      ids: deps.ids,
      config: deps.baseConfig ?? defaultConfig,
    });
    this.#jobPlan = new InMemoryJobPlan(deps.pack.jobs(), deps.clock);
    this.#planner = deps.planner ?? createRulePlanner();
    this.#data = deps.pack;
  }

  /**
   * Opens the station: replays the occupancy and cleaning-plan changes recorded on the station
   * stream (hash-chained), catches up on executed moves and extensions, then projects.
   */
  static async open(deps: StationDeps): Promise<Station> {
    const station = new Station(deps);
    const recorded = await station.#station.load(STATION_STREAM_ID);
    station.#stationVersion = recorded.length;
    for (const e of recorded) {
      if (e.type === 'OccupancyChangeRecorded') {
        station.#changes.push(e.payload.change);
        station.#occupancyRefs.add(e.payload.ref);
      } else if (e.type === 'CleaningPlanChanged') {
        await station.#jobPlan.reschedule(
          e.payload.jobId,
          { scheduledDate: e.payload.scheduledDate, scheduledTime: e.payload.scheduledTime },
          e.payload.reason,
        );
      } else if (e.type === 'JobPlanChanged') {
        station.#jobPlan.restore(e.payload.change as JobPlanEvent);
      }
    }
    station.#jobEventsRecorded = station.#jobPlan.historySnapshot().length;
    station.#overlay();
    // Notifications are about what happens from now on: nothing is re-sent after a restart.
    station.#reactPosition = await station.#all.lastPosition();
    for (const c of await (await station.#service()).svc.list()) station.#seeGuests(c);
    await station.#serial(async () => {
      await station.#afterWrite();
      await station.#project(true);
    });
    return station;
  }

  get clock(): Clock {
    return this.#deps.clock;
  }

  /** The pack plus every occupancy change received so far. */
  get data(): ArbioDataSource {
    return this.#data;
  }

  // -------------------------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------------------------

  async config(): Promise<CoreConfig> {
    return this.#learning.policy();
  }

  async tickets(): Promise<readonly Case[]> {
    return (await this.#service()).svc.list();
  }

  /** Decision cards this person may decide, most urgent first. */
  async inbox(viewer: StaffActor): Promise<readonly DecisionCard[]> {
    const { svc, config } = await this.#service();
    return this.#cardsFor(viewer, await svc.list(), config);
  }

  /** What the guest of this reservation may see: guest views only (templates, no free text). */
  async guestStatus(reservationId: string): Promise<GuestStatus> {
    const tickets = await this.tickets();
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const views: GuestView[] = [];
    for (const c of tickets) {
      if (!c.affectedReservations.some((r) => r.reservationId === reservationId)) continue;
      const incident = c.parentId ? (byId.get(c.parentId) ?? null) : null;
      const view = toGuestView(c, reservationId, { data: this.#data, incident });
      if (view) views.push(view);
    }
    return {
      reservationId,
      tickets: views,
      // Same gate as the release itself: never "ready" when the release would be refused.
      backupCodeReady: tickets.some((c) =>
        c.actions.some(
          (a) =>
            a.type === 'release_backup_code' &&
            backupAccessGate({
              state: c,
              action: a,
              actor: { source: 'guest', reservationId },
              data: this.#data,
              now: this.#deps.clock.now(),
            }).ok,
        ),
      ),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Intake (signed webhooks, demo controls and the guest app all come through here)
  // -------------------------------------------------------------------------------------------

  /** A guest case from the extraction step: open (or update) the case, assess, plan. */
  intakeGuestCase(raw: unknown): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(async () => {
      const parsed = GuestCaseInputSchema.safeParse(raw);
      if (!parsed.success) return err(validation(parsed.error.issues));
      return this.#guestCase(parsed.data, EXTRACTION_BOT);
    });
  }

  async #guestCase(g: GuestCaseInput, actor: Actor): Promise<Result<IntakeResult, DomainError>> {
    const key = `guest_case:${g.extractionId}`;
    const seen = await findIntake(this.#deps.db, key);
    if (seen) return ok({ ticketId: seen.ticketId, duplicate: true, proposalIds: [] });

    const { svc, config } = await this.#service();
    const ticketId = await this.#openOrUpdate(svc, g, actor);
    if (!ticketId.ok) return ticketId;
    await this.#assess(svc, config, ticketId.value);
    const proposals = await this.#planner.plan(
      await this.#input(svc, config, {
        kind: 'guest_case',
        guestCase: g,
        ticketId: ticketId.value,
      }),
    );
    const proposalIds = await this.#record(svc, proposals);
    await this.#afterWrite();
    await this.#receipt(key, 'guest_case', ticketId.value);
    await this.#project();
    return ok({ ticketId: ticketId.value, duplicate: false, proposalIds });
  }

  /** What the voice/chat bot understood. Bots send intents, never actions. */
  intakeIntent(raw: unknown): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(() => this.#intakeIntent(raw, null));
  }

  /**
   * An intent the verified guest sent through the guest app: recorded on the station stream
   * with the guest's session (GuestIntentReceived), and the guest's statements become facts
   * as the guest. The reservation always comes from the guest token.
   */
  guestIntent(
    guest: GuestActor,
    raw: unknown,
  ): Promise<Result<IntakeResult & { readonly check: RequestCheck | null }, DomainError>> {
    return this.#serial(async () => {
      const parsed = IntentSchema.safeParse(raw);
      if (!parsed.success) return err(validation(parsed.error.issues));
      if (parsed.data.reservationId !== guest.reservationId) {
        return err(domainError('FORBIDDEN', 'An intent is only for the guest’s own reservation'));
      }
      const result = await this.#intakeIntent(parsed.data, guest);
      if (!result.ok) return result;
      if (result.value.duplicate) {
        // Asking twice shows the first answer again.
        const first = (await this.stationEvents()).find(
          (e) => e.type === 'GuestIntentReceived' && e.payload.intentId === parsed.data.intentId,
        );
        const check =
          first?.type === 'GuestIntentReceived' ? (first.payload.check ?? null) : null;
        return ok({ ...result.value, check });
      }
      const check = result.value.check ?? null;
      await this.#recordStation(
        'GuestIntentReceived',
        {
          intentId: parsed.data.intentId,
          reservationId: guest.reservationId,
          kind: parsed.data.kind,
          ticketId: result.value.ticketId,
          details: requestDetailsOf(parsed.data.details),
          ...(check ? { check } : {}),
        },
        guest,
      );
      await this.#project();
      return ok({ ...result.value, check });
    });
  }

  async #intakeIntent(
    raw: unknown,
    guest: GuestActor | null,
  ): Promise<Result<IntakeResult & { readonly check?: RequestCheck | null }, DomainError>> {
    const parsed = IntentSchema.safeParse(raw);
    if (!parsed.success) return err(validation(parsed.error.issues));
    const intent = parsed.data;
    const key = `intent:${intent.intentId}`;
    const seen = await findIntake(this.#deps.db, key);
    if (seen) return ok({ ticketId: seen.ticketId, duplicate: true, proposalIds: [] });

    const { svc, config } = await this.#service();
    // Guest requests: Station's instant answer, from the same feasibility check as the proposal.
    let check: RequestCheck | null = null;
    if (GUEST_REQUEST_KINDS.includes(intent.kind)) {
      const checked = checkGuestRequest(
        intent,
        await this.#input(svc, config, { kind: 'intent', intent }),
      );
      if (!checked.ok) return checked;
      check = checked.value;
    }
    const mapped = await this.#mapIntent(svc, config, intent, guest);
    if (!mapped.ok) return mapped;
    // A lead let Station approve feasible requests of this kind on its own: no card.
    if (requestRunsOnItsOwn(mapped.value, check, config)) {
      const ticketId = await this.#applyOnItsOwn(svc, mapped.value);
      if (ticketId) {
        await this.#afterWrite();
        await this.#receipt(key, 'intent', ticketId);
        await this.#project();
        return ok({ ticketId, duplicate: false, proposalIds: [], check });
      }
    }
    const [proposal = mapped.value] = await this.#refine(svc, config, { kind: 'intent', intent }, [
      mapped.value,
    ]);
    const proposalIds = await this.#record(svc, [proposal], {
      source: 'bot',
      botId: intent.botId,
    });
    const ticketId = await this.#ticketOfProposal(svc, proposal, proposalIds);
    await this.#afterWrite();
    await this.#receipt(key, 'intent', ticketId);
    await this.#project();
    return ok({ ticketId, duplicate: false, proposalIds, check });
  }

  /**
   * Carries out a feasible guest request a lead let Station handle on its own: opens the
   * request ticket and proposes the (safe_auto) action as the planner; #afterWrite runs it.
   * The core re-checks the policy: anything that no longer fits waits for a person.
   */
  async #applyOnItsOwn(svc: CaseService, proposal: Proposal): Promise<string | null> {
    const opens = newTicketOf(proposal);
    let target = proposal.ticketId
      ? (rootTicketOf(await svc.list(), proposal.ticketId)?.id ?? null)
      : null;
    let bound = proposal;
    if (opens) {
      const opened = await svc.openOrAttach(opens, SYSTEM_ACTOR);
      if (!opened.ok) return null;
      target = opened.value.case.id;
      bound = bindNewTicket(proposal, target);
      await this.#receipt(`detector:${opens.dedupeKey}`, 'detector', target);
    }
    if (!target) return null;
    const commands = stepsToCommands(bound.steps, {
      tickets: await svc.list(),
      actor: { source: 'bot', botId: this.#planner.id },
      ids: this.#deps.ids,
    });
    if (!commands.ok) return target;
    for (const command of commands.value) {
      const r = await svc.execute(command);
      if (!r.ok) {
        this.#deps.logger.warn('request not carried out on its own', { errorCode: r.error.code });
        break;
      }
    }
    return target;
  }

  /** Technician notes, emails, device events, partner updates, new bookings, cancellations. */
  intakeExternalEvent(raw: unknown): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(async () => {
      const parsed = ExternalEventInputSchema.safeParse(raw);
      if (!parsed.success) return err(validation(parsed.error.issues));
      const event = parsed.data;
      const key = `external_event:${event.eventId}`;
      const seen = await findIntake(this.#deps.db, key);
      if (seen) return ok({ ticketId: seen.ticketId, duplicate: true, proposalIds: [] });

      const occupancy = this.#occupancyChangeOf(event);
      const { svc, config } = await this.#service();
      if (occupancy) {
        if (!occupancy.ok) return occupancy;
        const result = await this.#applyOccupancy(
          config,
          occupancy.value,
          key,
          event.party ? { source: 'external_party', party: event.party } : SYSTEM_ACTOR,
        );
        await this.#receipt(key, 'occupancy_change', null);
        await this.#project();
        return ok({ ticketId: null, duplicate: false, proposalIds: result });
      }

      const tickets = await svc.list();
      const ticket = event.ticketId ? rootTicketOf(tickets, event.ticketId) : undefined;
      if (event.ticketId && !ticket) {
        return err(domainError('UNKNOWN_TICKET', `No ticket ${event.ticketId}`));
      }
      if (ticket) {
        const recorded = await svc.execute(
          event.party && event.outcome
            ? {
                type: 'RecordExternalReport',
                caseId: ticket.id,
                actor: { source: 'external_party', party: event.party },
                party: event.party,
                outcome: event.outcome,
                text: event.text,
              }
            : {
                type: 'AddInternalNote',
                caseId: ticket.id,
                actor: SYSTEM_ACTOR,
                text: `${event.kind.replaceAll('_', ' ')}${
                  event.party ? ` (${event.party.name})` : ''
                }: ${event.text}`,
              },
        );
        if (!recorded.ok) return recorded;
      }
      const proposals = await this.#planner.plan(
        await this.#input(svc, config, { kind: 'external_event', event }),
      );
      const proposalIds = await this.#record(svc, proposals);
      await this.#afterWrite();
      await this.#receipt(key, 'external_event', ticket?.id ?? null);
      await this.#project();
      return ok({ ticketId: ticket?.id ?? null, duplicate: false, proposalIds });
    });
  }

  /** A cleaning partner moves a job (parsed upstream). Replayed into the job plan on restart. */
  rescheduleJob(raw: unknown): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(async () => {
      const parsed = JobChangeSchema.safeParse(raw);
      if (!parsed.success) return err(validation(parsed.error.issues));
      const change = parsed.data;
      const { svc } = await this.#service();
      const moved = await svc.rescheduleJob(
        change.jobId,
        { scheduledDate: change.scheduledDate, scheduledTime: change.scheduledTime },
        change.reason,
      );
      if (!moved.ok) return moved;
      // The move is persisted with every other plan change (JobPlanChanged, see #project).
      await this.#afterWrite();
      await this.#project();
      return ok({ ticketId: null, duplicate: false, proposalIds: [] });
    });
  }

  /** Runs every detector and the repair planner over all tickets. */
  detectorSweep(): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(async () => {
      const { svc, config } = await this.#service();
      const proposals = await this.#planner.plan(
        await this.#input(svc, config, { kind: 'detector_sweep' }),
      );
      const proposalIds = await this.#record(svc, proposals);
      await this.#afterWrite();
      await this.#project();
      return ok({ ticketId: null, duplicate: false, proposalIds });
    });
  }

  /** Time-based rules (escalations, handover and shift-end prompts), then the projection. */
  tick(): Promise<readonly CaseEvent[]> {
    return this.#serial(async () => {
      const { svc } = await this.#service();
      const events = await svc.tickAll();
      await this.#afterWrite();
      await this.#project(true);
      return events;
    });
  }

  /**
   * Phase 4: the verified guest receives the backup code a person approved for their
   * reservation. The core decides (ReleaseBackupCode) and records resource ids only; the code
   * itself is read from the data pack here, at response time, and only returned to the guest:
   * never stored, logged, projected or put into a card or planner context.
   */
  releaseBackupCode(guest: GuestActor): Promise<Result<BackupCodeRelease, DomainError>> {
    return this.#serial(async () => {
      const { svc } = await this.#service();
      const now = this.#deps.clock.now();
      const pending = (await svc.list()).flatMap((c) =>
        c.actions
          .filter(
            (a) =>
              a.type === 'release_backup_code' &&
              a.state === 'approved' &&
              a.params.reservationId === guest.reservationId &&
              c.refs.reservationIds.includes(guest.reservationId),
          )
          .map((a) => ({
            c,
            a,
            gate: backupAccessGate({ state: c, action: a, actor: guest, data: this.#data, now }),
          })),
      );
      const target = pending.find((p) => p.gate.ok) ?? pending[0];
      if (!target) {
        return err(domainError('UNKNOWN_ACTION', 'No backup code is approved for this stay'));
      }
      // A refusal is recorded once per action and reason; repeats answer from the same gate.
      if (!target.gate.ok) {
        const { rule, reason } = target.gate;
        const history = await svc.history(target.c.id);
        const seen = history.some(
          (e) =>
            e.type === 'PolicyEvaluated' &&
            e.payload.actionId === target.a.id &&
            !e.payload.allowed &&
            e.payload.rule === rule,
        );
        if (seen) return ok({ released: false, denied: { rule, reason } });
      }
      const r = await svc.execute({
        type: 'ReleaseBackupCode',
        caseId: target.c.id,
        actor: guest,
        actionId: target.a.id,
        channel: 'guest_app',
      });
      if (!r.ok) return r;
      await this.#project();
      const [denied] = denialsOf(r.value.events);
      if (denied) return ok({ released: false, denied });
      const released = r.value.events.flatMap((e) =>
        e.type === 'AccessCodeReleased' ? [e.payload] : [],
      );
      const unitId = this.#data.reservation(guest.reservationId)?.unitResourceId ?? '';
      const lockCodes = this.#data.accessCodesForReservation(guest.reservationId);
      const keyBox = backupKeyBoxCodes(unitId, this.#data);
      type Released = Extract<BackupCodeRelease, { released: true }>['codes'][number];
      const codes = released.flatMap((ref): Released[] => {
        if (ref.kind === 'key_box') {
          const found = keyBox.find((k) => k.source === ref.resourceRef);
          return found
            ? [
                {
                  kind: ref.kind,
                  resourceId: ref.resourceRef,
                  lockId: null,
                  code: found.code,
                  validUntil: null,
                },
              ]
            : [];
        }
        const found = lockCodes.find((c) => c.resourceId === ref.resourceRef);
        return found
          ? [
              {
                kind: ref.kind,
                resourceId: found.resourceId,
                lockId: found.smartLockResourceId,
                code: found.code,
                validUntil: found.validUntil,
              },
            ]
          : [];
      });
      return ok({ released: true, codes });
    });
  }

  // -------------------------------------------------------------------------------------------
  // Staff
  // -------------------------------------------------------------------------------------------

  /**
   * Decisions on cards, one after the other (several cards = one call). A card must be in the
   * person's own inbox; the core still checks authority on every command it causes.
   */
  decide(
    viewer: StaffActor,
    requests: readonly DecisionRequest[],
  ): Promise<readonly DecisionOutcome[]> {
    return this.#serial(async () => {
      const outcomes: DecisionOutcome[] = [];
      for (const request of requests) {
        const { svc, config } = await this.#service();
        const tickets = await svc.list();
        const card = this.#cardsFor(viewer, tickets, config).find((c) => c.id === request.cardId);
        if (!card) {
          outcomes.push({
            cardId: request.cardId,
            ok: false,
            error: { code: 'UNKNOWN_CARD', message: 'This card is not in your inbox' },
          });
          continue;
        }
        const now = this.#deps.clock.now();
        const decision = DecisionSchema.parse({
          id: this.#deps.ids.next('dec'),
          cardId: card.id,
          ticketId: card.ticketId,
          subject: card.subject,
          outcome: request.outcome,
          optionId: request.optionId ?? null,
          edits: request.edits ?? [],
          reason: request.reason ?? null,
          actionType: null,
          correction: null,
          decidedBy: viewer.staffId,
          decidedAt: now.toISOString(),
        });
        const run = await runDecision(svc, decision, card, {
          tickets,
          actor: viewer,
          ids: this.#deps.ids,
          now,
        });
        if (!run.ok) {
          outcomes.push({
            cardId: card.id,
            ok: false,
            error: { code: run.error.code, message: run.error.message },
          });
          continue;
        }
        // Learning observes every recorded decision (stats, rule and autonomy suggestions).
        for (const e of run.value.events) {
          if (e.type !== 'DecisionRecorded') continue;
          const observed = await this.#learning.execute({
            type: 'ObserveDecision',
            actor: SYSTEM_ACTOR,
            decision: e.payload.decision,
          });
          if (!observed.ok) {
            this.#deps.logger.warn('learning could not observe a decision', {
              errorCode: observed.error.code,
            });
          }
        }
        outcomes.push({
          cardId: card.id,
          ok: true,
          decisionId: decision.id,
          ticketId: card.ticketId,
          denials: denialsOf(run.value.events),
        });
      }
      await this.#afterWrite();
      await this.#project();
      return outcomes;
    });
  }

  /**
   * One command on a ticket in the tree (root or subticket): claim, release, handover,
   * accept, decline. `build` gets the stream (root case) id.
   */
  ticketCommand(
    ticketId: string,
    build: (caseId: string) => CommandInput,
  ): Promise<Result<readonly CaseEvent[], DomainError>> {
    return this.#serial(async () => {
      const { svc } = await this.#service();
      const root = rootTicketOf(await svc.list(), ticketId);
      if (!root) return err(domainError('UNKNOWN_TICKET', `No ticket ${ticketId}`));
      const r = await svc.execute(build(root.id));
      if (!r.ok) return r;
      await this.#afterWrite();
      await this.#project();
      return ok(r.value.events);
    });
  }

  /** HOW_WE_WORK §11.2: the problem is the building, not the flat → open or join the incident. */
  escalateToIncident(
    caseId: string,
    actor: StaffActor,
  ): Promise<Result<{ readonly incidentId: string }, DomainError>> {
    return this.#serial(async () => {
      const { svc } = await this.#service();
      const link = await svc.escalateToBuildingIncident(caseId, actor);
      if (!link.ok) return link;
      await this.#project();
      return ok({ incidentId: link.value.incident.id });
    });
  }

  // -------------------------------------------------------------------------------------------
  // Learning (a lead decides: rule suggestions, autonomy promotions)
  // -------------------------------------------------------------------------------------------

  learningState(): Promise<LearningState> {
    return this.#learning.state();
  }

  /** A lead's learning command; the core records denials (LearningPolicyEvaluated). */
  learningCommand(
    command: LearningCommandInput,
  ): Promise<Result<{ readonly events: readonly LearningEvent[] }, DomainError>> {
    return this.#serial(async () => {
      const r = await this.#learning.execute(command);
      if (!r.ok) return r;
      await this.#project(true);
      return ok({ events: r.value.events });
    });
  }

  /** Audits a guest link a staff member issued (the token itself is never stored). */
  recordGuestLink(
    staff: StaffActor,
    link: { readonly reservationId: string; readonly linkId: string; readonly expiresAt: Date },
  ): Promise<void> {
    return this.#serial(async () => {
      await this.#recordStation(
        'GuestLinkIssued',
        {
          reservationId: link.reservationId,
          linkId: link.linkId,
          expiresAt: link.expiresAt.toISOString(),
        },
        staff,
      );
      await this.#project();
    });
  }

  /** Audits a revoked guest link (who revoked which link). */
  recordGuestLinkRevoked(
    staff: StaffActor,
    link: { readonly reservationId: string; readonly linkId: string },
  ): Promise<void> {
    return this.#serial(async () => {
      await this.#recordStation('GuestLinkRevoked', link, staff);
      await this.#project();
    });
  }

  /** POST /tickets: a staff member opens a ticket by hand (idempotent per requestId). */
  openStaffTicket(
    staff: StaffActor,
    raw: unknown,
    attachmentIds: readonly string[] = [],
  ): Promise<Result<{ readonly ticketId: string; readonly duplicate: boolean }, DomainError>> {
    return this.#serial(async () => {
      const { svc, config } = await this.#service();
      const opened = await svc.openStaffCase(raw, staff);
      if (!opened.ok) return opened;
      const ticketId = opened.value.case.id;
      if (!opened.value.duplicate) {
        await this.#attach(svc, ticketId, staff, attachmentIds);
        await this.#assess(svc, config, ticketId);
        // Station suggests the next step for the new ticket too (repair plan, AI when on).
        const swept = (
          await this.#planner.plan(await this.#input(svc, config, { kind: 'detector_sweep' }))
        ).filter((p) => p.ticketId === ticketId);
        await this.#record(
          svc,
          await this.#refine(svc, config, { kind: 'detector_sweep' }, swept),
        );
        await this.#afterWrite();
        await this.#project();
      }
      return ok({ ticketId, duplicate: opened.value.duplicate });
    });
  }

  /**
   * POST /guest/reports: the verified guest reports a problem in the app. It goes through the
   * same path as a confirmed voice report (open or update, assess, plan), as the guest.
   */
  guestReport(
    guest: GuestActor,
    raw: unknown,
    attachmentIds: readonly string[] = [],
  ): Promise<Result<IntakeResult, DomainError>> {
    return this.#serial(async () => {
      const parsed = GuestCaseInputSchema.safeParse(raw);
      if (!parsed.success) return err(validation(parsed.error.issues));
      if (parsed.data.reservationId !== guest.reservationId) {
        return err(domainError('FORBIDDEN', 'A report is only for the guest’s own reservation'));
      }
      const result = await this.#guestCase(parsed.data, guest);
      if (result.ok && !result.value.duplicate && result.value.ticketId) {
        const { svc } = await this.#service();
        await this.#attach(svc, result.value.ticketId, guest, attachmentIds);
        await this.#project();
      }
      return result;
    });
  }

  /** Records stored attachments on a ticket (AttachmentAdded per file). */
  addAttachments(
    ticketId: string,
    actor: Actor,
    files: readonly {
      readonly attachmentId: string;
      readonly kind: 'photo' | 'file';
      readonly contentType: string;
      readonly sizeBytes: number;
    }[],
  ): Promise<Result<readonly CaseEvent[], DomainError>> {
    return this.#serial(async () => {
      const { svc } = await this.#service();
      const root = rootTicketOf(await svc.list(), ticketId);
      if (!root) return err(domainError('UNKNOWN_TICKET', `No ticket ${ticketId}`));
      const events: CaseEvent[] = [];
      for (const f of files) {
        const r = await svc.execute({ type: 'RecordAttachment', caseId: root.id, actor, ...f });
        if (!r.ok) return r;
        events.push(...r.value.events);
      }
      await this.#project();
      return ok(events);
    });
  }

  /** Cleans outside text like event text (pack secrets, announced codes, contacts, names). */
  cleanText(text: string, reservationId: string | null): string {
    return redactForEvent(text, this.#data, reservationId ? [reservationId] : []);
  }

  /** Links a conversation to a ticket (ConversationLinked on its stream). */
  linkConversation(
    ticketId: string,
    conversationId: string,
  ): Promise<Result<readonly CaseEvent[], DomainError>> {
    return this.ticketCommand(ticketId, (caseId) => ({
      type: 'LinkConversation',
      caseId,
      actor: SYSTEM_ACTOR,
      conversationId,
    }));
  }

  /** The events of one ticket stream, oldest first (timeline). */
  async history(caseId: string): Promise<readonly CaseEvent[]> {
    return (await this.#service()).svc.history(caseId);
  }

  /** Station stream events (guest intents, links), oldest first. */
  async stationEvents(): Promise<readonly StationEvent[]> {
    return this.#station.load(STATION_STREAM_ID);
  }

  /** The decision cards of one ticket this person may decide. */
  async cardsOfTicket(viewer: StaffActor, ticketId: string): Promise<readonly DecisionCard[]> {
    const { svc, config } = await this.#service();
    const tickets = await svc.list();
    const root = rootTicketOf(tickets, ticketId);
    const ids = new Set([
      ticketId,
      ...(root ? [root.id, ...root.subtickets.map((t) => t.id)] : []),
    ]);
    return this.#cardsFor(viewer, tickets, config).filter((c) => ids.has(c.ticketId));
  }

  /** Publishes a live notice for a conversation change (no payload; clients refetch). */
  publishConversation(conversationId: string, ticketIds: readonly string[]): void {
    this.#conversationSeq += 1;
    this.#deps.bus.publish({
      streamId: `conversation:${conversationId}`,
      seq: this.#conversationSeq,
      type: 'ConversationUpdated',
      occurredAt: this.#deps.clock.now().toISOString(),
      resource: 'conversation',
      ticketId: ticketIds[0] ?? null,
      conversationId,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Internals (always called inside #serial)
  // -------------------------------------------------------------------------------------------

  async #attach(
    svc: CaseService,
    ticketId: string,
    actor: Actor,
    attachmentIds: readonly string[],
  ): Promise<void> {
    if (attachmentIds.length === 0) return;
    const rows = await this.#deps.attachments?.claim(attachmentIds, ticketId);
    for (const row of rows ?? []) {
      const r = await svc.execute({
        type: 'RecordAttachment',
        caseId: ticketId,
        actor,
        attachmentId: row.attachmentId,
        kind: row.kind,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
      });
      if (!r.ok) this.#deps.logger.warn('attachment not recorded', { errorCode: r.error.code });
    }
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #overlay(): void {
    this.#data =
      this.#changes.length > 0
        ? applyOccupancyChanges(this.#deps.pack, this.#changes)
        : this.#deps.pack;
  }

  async #service(): Promise<{ readonly svc: CaseService; readonly config: CoreConfig }> {
    const config = await this.#learning.policy();
    const svc = new CaseService({
      store: this.#cases,
      data: this.#data,
      jobPlan: this.#jobPlan,
      clock: this.#deps.clock,
      ids: this.#deps.ids,
      config,
    });
    return { svc, config };
  }

  #cardsFor(
    viewer: StaffActor,
    tickets: readonly Case[],
    config: CoreConfig,
  ): readonly DecisionCard[] {
    return buildDecisionCards({
      tickets,
      viewer,
      data: this.#data,
      now: this.#deps.clock.now(),
      config,
      jobs: this.#jobPlan.snapshot(),
    });
  }

  /** AI refinement (Gemini planner) of proposals planned elsewhere; identity without it. */
  async #refine(
    svc: CaseService,
    config: CoreConfig,
    trigger: PlannerTrigger,
    proposals: readonly Proposal[],
  ): Promise<readonly Proposal[]> {
    if (!isRefiningPlanner(this.#planner) || proposals.length === 0) return proposals;
    return this.#planner.refine(await this.#input(svc, config, trigger), proposals);
  }

  async #input(
    svc: CaseService,
    config: CoreConfig,
    trigger: PlannerTrigger,
  ): Promise<PlannerInput> {
    return {
      trigger,
      tickets: await svc.list(),
      data: this.#data,
      jobs: this.#jobPlan.snapshot(),
      config,
      now: this.#deps.clock.now(),
      ids: this.#deps.ids,
    };
  }

  /** A second extraction of the same open conversation updates the facts instead of opening. */
  async #openOrUpdate(
    svc: CaseService,
    g: GuestCaseInput,
    actor: Actor = EXTRACTION_BOT,
  ): Promise<Result<string, DomainError>> {
    const open = (await svc.list()).filter(
      (c) => !isTerminal(c.status) && c.refs.reservationIds.includes(g.reservationId),
    );
    // Same conversation, or the same problem already open for this guest (e.g. a proactive
    // lock-battery case when the guest then reports the lockout): one problem, one ticket.
    const existing =
      open.find((c) => c.linkedConversationIds.includes(g.conversationId)) ??
      open.find(
        (c) => c.ticketKind === 'case' && c.scope !== 'building' && c.category === g.category,
      );
    if (existing) {
      const updated = await svc.execute({
        type: 'UpdateFacts',
        caseId: existing.id,
        actor,
        guestCase: g,
      });
      return updated.ok ? ok(existing.id) : updated;
    }
    const opened = await svc.openFromGuestCase(g, actor);
    return opened.ok ? ok(opened.value.case.id) : opened;
  }

  /** Building-aware priority for repairs (assessPriority with reasons), applied by the system. */
  async #assess(svc: CaseService, config: CoreConfig, caseId: string): Promise<void> {
    const c = await svc.get(caseId);
    if (!c || isTerminal(c.status) || !checkRepair(c, config).repair) return;
    const assessment = assessPriority(c, this.#data, this.#deps.clock.now(), {
      config,
      jobs: this.#jobPlan.snapshot(),
    });
    const applied = await svc.execute({
      type: 'ApplyPriorityAssessment',
      caseId,
      actor: SYSTEM_ACTOR,
      assessment,
    });
    if (!applied.ok) {
      this.#deps.logger.warn('priority assessment not applied', { errorCode: applied.error.code });
    }
  }

  /**
   * Intent → proposal. A guest statement (fixed, still broken, yes/no to a move) first becomes
   * facts on the ticket; the proposal is then planned on the updated ticket.
   */
  async #mapIntent(
    svc: CaseService,
    config: CoreConfig,
    intent: Intent,
    guest: GuestActor | null = null,
  ): Promise<Result<Proposal, DomainError>> {
    const input = await this.#input(svc, config, { kind: 'intent', intent });
    const first = mapIntent(intent, input);
    if (!first.ok || !first.value.ticketId) return first;
    const ticket = rootTicketOf(input.tickets, first.value.ticketId);
    if (!ticket) return first;
    const facts = intentFactCommands(intent, ticket);
    if (!facts.ok) return facts;
    if (facts.value.length === 0) return first;
    for (const command of facts.value) {
      // From the guest app the guest speaks for themselves (actor guest, with the session).
      const r = await svc.execute(guest ? { ...command, actor: guest } : command);
      if (!r.ok) return r;
    }
    return mapIntent(intent, await this.#input(svc, config, { kind: 'intent', intent }));
  }

  async #ticketOfProposal(
    svc: CaseService,
    proposal: Proposal,
    recorded: readonly string[],
  ): Promise<string | null> {
    const tickets = await svc.list();
    if (proposal.ticketId) return rootTicketOf(tickets, proposal.ticketId)?.id ?? null;
    // A proposal that opened a new ticket: it was recorded on that ticket.
    const id = recorded[0];
    return id ? (tickets.find((t) => t.proposals.some((p) => p.id === id))?.id ?? null) : null;
  }

  /**
   * Records proposals on their tickets. A proposal that opens a ticket (detector finding,
   * guest request without a ticket) opens or attaches it first, once per finding.
   */
  async #record(
    svc: CaseService,
    proposals: readonly Proposal[],
    actor: Actor = { source: 'bot', botId: this.#planner.id },
  ): Promise<string[]> {
    const recorded: string[] = [];
    for (const proposal of proposals) {
      const opens = newTicketOf(proposal);
      let target: string | null = null;
      let toRecord = proposal;
      if (opens) {
        const key = `detector:${opens.dedupeKey}`;
        if (await findIntake(this.#deps.db, key)) continue;
        const opened = await svc.openOrAttach(opens, SYSTEM_ACTOR);
        if (!opened.ok) {
          this.#deps.logger.warn('proposed ticket not opened', { errorCode: opened.error.code });
          continue;
        }
        target = opened.value.case.id;
        toRecord = bindNewTicket(proposal, target);
        await this.#receipt(key, 'detector', target);
        if (toRecord.steps.length === 0 && toRecord.alternatives.length === 0) continue;
      } else if (proposal.ticketId) {
        target = rootTicketOf(await svc.list(), proposal.ticketId)?.id ?? null;
      }
      if (!target) continue;
      const ticket = await svc.get(target);
      if (ticket && duplicateOf(ticket, toRecord)) continue;
      const r = await svc.execute({
        type: 'RecordProposal',
        caseId: target,
        actor,
        proposal: toRecord,
      });
      if (r.ok) recorded.push(toRecord.id);
      else this.#deps.logger.warn('proposal not recorded', { errorCode: r.error.code });
    }
    return recorded;
  }

  /**
   * Runs what needs no further person: safe_auto actions, and one_tap actions a person already
   * approved (the tap was the decision) once owner consent allows it. Never an action that
   * hands out a code (ReleaseBackupCode only), never human_only.
   */
  async #autoExecute(svc: CaseService): Promise<void> {
    for (const c of await svc.list()) {
      if (isTerminal(c.status)) continue;
      for (const a of c.actions) {
        if (CODE_RELEASE_ACTIONS.includes(a.type)) continue;
        const safe = a.tier === 'safe_auto' && a.state === 'proposed';
        const tapped = a.tier === 'one_tap' && a.state === 'approved' && isConsentSatisfied(c, a);
        if (!safe && !tapped) continue;
        const r = await svc.execute({
          type: 'ExecuteAction',
          caseId: c.id,
          actor: SYSTEM_ACTOR,
          actionId: a.id,
        });
        if (!r.ok) this.#deps.logger.warn('action not executed', { errorCode: r.error.code });
      }
    }
  }

  /**
   * After every write: run what needs no person, then turn executed moves and extensions into
   * occupancy changes (spec: re-run priority on every occupancy change), then run again.
   */
  async #afterWrite(): Promise<void> {
    for (let round = 0; round < 3; round++) {
      const { svc, config } = await this.#service();
      await this.#autoExecute(svc);
      const changes = await this.#executedOccupancyChanges(svc);
      if (changes.length === 0) return;
      for (const { change, ref, approvedBy } of changes) {
        await this.#applyOccupancy(config, change, ref, SYSTEM_ACTOR, approvedBy);
      }
    }
  }

  /** Executed relocate_guest / extend_stay actions not yet recorded as occupancy changes. */
  async #executedOccupancyChanges(
    svc: CaseService,
  ): Promise<{ change: OccupancyChange; ref: string; approvedBy: string | null }[]> {
    const out: { change: OccupancyChange; ref: string; approvedBy: string | null }[] = [];
    let byId: Map<string, Case> | null = null;
    for (;;) {
      const batch = await this.#all.readAll({ afterPosition: this.#scanPosition, limit: 1000 });
      if (batch.length === 0) break;
      for (const { position, event } of batch) {
        this.#scanPosition = position;
        if (!('caseId' in event)) continue;
        const ref = `${event.caseId}:${event.seq}`;
        if (this.#occupancyRefs.has(ref)) continue;
        let raw: unknown = null;
        if (
          event.type === 'ReservationChangeRecorded' &&
          event.payload.change.kind === 'extension'
        ) {
          raw = {
            kind: 'extension',
            reservationId: event.payload.change.reservationId,
            newDepartureDate: event.payload.change.newDepartureDate,
          };
        } else if (event.type === 'ActionExecuted') {
          byId ??= new Map((await svc.list()).map((c) => [c.id, c]));
          const action = byId
            .get(event.caseId)
            ?.actions.find((a) => a.id === event.payload.actionId);
          const p = action?.params;
          if (
            action?.type === 'relocate_guest' &&
            p &&
            typeof p.reservationId === 'string' &&
            typeof p.toUnitId === 'string'
          ) {
            const tz = this.#data.resolveUnit(p.toUnitId)?.timeZone ?? 'Europe/Berlin';
            const from = typeof p.from === 'string' ? new Date(p.from) : new Date(event.occurredAt);
            raw = {
              kind: 'relocation',
              reservationId: p.reservationId,
              toUnitId: p.toUnitId,
              fromDate: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(from),
            };
          }
        }
        if (!raw) continue;
        const change = validateOccupancyChange(this.#data, {
          ...(raw as object),
          at: event.occurredAt,
          source: { file: 'event', id: ref, note: event.type },
        });
        if (change.ok) out.push({ change: change.value, ref, approvedBy: event.approvedBy });
        else this.#deps.logger.warn('occupancy change not valid', { errorCode: change.error.code });
      }
    }
    return out;
  }

  #occupancyChangeOf(event: ExternalEventInput): Result<OccupancyChange, DomainError> | null {
    const at = event.occurredAt;
    if (event.kind === 'new_booking') {
      if (!event.reservation) {
        return err(domainError('VALIDATION_FAILED', 'reservation: required for new_booking'));
      }
      return validateOccupancyChange(this.#data, {
        kind: 'new_booking',
        at,
        source: { file: 'event', id: event.eventId, note: 'new booking' },
        reservation: event.reservation,
      });
    }
    if (event.kind === 'cancellation') {
      if (!event.reservationId) {
        return err(domainError('VALIDATION_FAILED', 'reservationId: required for cancellation'));
      }
      return validateOccupancyChange(this.#data, {
        kind: 'cancellation',
        at,
        source: { file: 'event', id: event.eventId, note: 'cancellation' },
        reservationId: event.reservationId,
      });
    }
    return null;
  }

  /**
   * Records the change on the station stream (hash-chained, replayed after a restart), then:
   * overlay → re-assess repairs nearby → the planner reacts to the same change.
   */
  async #applyOccupancy(
    config: CoreConfig,
    change: OccupancyChange,
    ref: string,
    actor: Actor,
    approvedBy: string | null = null,
  ): Promise<string[]> {
    await this.#recordStation('OccupancyChangeRecorded', { change, ref }, actor, approvedBy);
    this.#occupancyRefs.add(ref);
    this.#changes.push(change);
    this.#overlay();
    const fresh = (await this.#service()).svc;
    const commands = reassessOnOccupancyChange({
      change,
      tickets: await fresh.list(),
      data: this.#data,
      jobs: this.#jobPlan.snapshot(),
      now: this.#deps.clock.now(),
      config,
    });
    for (const command of commands) {
      const r = await fresh.execute(command);
      if (!r.ok) this.#deps.logger.warn('reassessment not applied', { errorCode: r.error.code });
    }
    const proposals = await this.#planner.plan(
      await this.#input(fresh, config, { kind: 'occupancy_change', change }),
    );
    return this.#record(fresh, proposals);
  }

  /** Idempotency receipt (key and ticket only; facts live in events). */
  async #receipt(key: string, kind: IntakeKind, ticketId: string | null): Promise<void> {
    await recordIntake(this.#deps.db, {
      key,
      kind,
      ticketId,
      payload: null,
      receivedAt: this.#deps.clock.now().toISOString(),
    });
  }

  /** Appends one event to the station stream (optimistic concurrency, one retry). */
  async #recordStation<T extends StationEventType>(
    type: T,
    payload: Extract<StationEvent, { type: T }>['payload'],
    actor: Actor,
    approvedBy: string | null = null,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const event = stationEvent(
        type,
        payload,
        actor,
        this.#stationVersion + 1,
        this.#deps.clock.now(),
        approvedBy,
      );
      const r = await this.#station.append(STATION_STREAM_ID, this.#stationVersion, [event]);
      if (r.ok) {
        this.#stationVersion += 1;
        return;
      }
      this.#stationVersion = (await this.#station.load(STATION_STREAM_ID)).length;
    }
    throw new Error('station stream append failed');
  }

  async #project(refresh = false): Promise<void> {
    await this.#persistJobPlan();
    await this.#react();
    const config = await this.#learning.policy();
    const result = await project({
      db: this.#deps.db,
      store: this.#all,
      tickets: async () => (await this.#service()).svc.list(),
      data: this.#data,
      jobs: this.#jobPlan.snapshot(),
      config,
      now: this.#deps.clock.now(),
      approvers: approversOf(config),
      refresh,
    });
    for (const notice of result.notices) this.#deps.bus.publish(notice);
  }

  /** New job plan history entries → JobPlanChanged on the station stream (replayed at boot). */
  async #persistJobPlan(): Promise<void> {
    const history = this.#jobPlan.historySnapshot();
    for (const change of history.slice(this.#jobEventsRecorded)) {
      const clean = (t: string) => redactForEvent(t, this.#data, []);
      const stored: JobPlanEvent =
        change.type === 'JobCreated'
          ? {
              ...change,
              reason: clean(change.reason).slice(0, 1000),
              job: {
                ...change.job,
                name: clean(change.job.name),
                notes: change.job.notes === null ? null : clean(change.job.notes),
              },
            }
          : change.type === 'JobFinished'
            ? {
                ...change,
                notes: change.notes === null ? null : clean(change.notes).slice(0, 4000),
              }
            : { ...change, reason: clean(change.reason).slice(0, 1000) };
      await this.#recordStation(
        'JobPlanChanged',
        { change: JobPlanEventSchema.parse(stored) },
        SYSTEM_ACTOR,
      );
      this.#jobEventsRecorded += 1;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Notifications (reactor): what changed since the last write → in-app notice + outbound
  // -------------------------------------------------------------------------------------------

  /** The guests of a case who can see it now, and what they see. */
  #seeGuests(c: Case): { reservationId: string; status: string; changed: boolean }[] {
    const out: { reservationId: string; status: string; changed: boolean }[] = [];
    for (const r of c.affectedReservations) {
      const view = toGuestView(c, r.reservationId, { data: this.#data, incident: null });
      if (!view) continue;
      const key = `${c.id}|${r.reservationId}`;
      const before = this.#guestSeen.get(key);
      this.#guestSeen.set(key, view.status);
      out.push({
        reservationId: r.reservationId,
        status: view.status,
        changed: before !== view.status,
      });
    }
    return out;
  }

  /**
   * After every write: a guest-facing status change becomes an in-app notice (GuestNotified,
   * templates only) and an email to the guest when the PMS has one; a new urgent ticket and a
   * handover become a staff alert (STAFF_ALERT_EMAILS). Every attempt is recorded
   * (NotificationAttempted, delivered or not). Delivery runs after the write, off the lock.
   */
  async #react(): Promise<void> {
    const n = this.#deps.notifications;
    const outgoing: Outgoing[] = [];
    const staffAlerts = new Map<string, 'staff_urgent_ticket' | 'staff_handover'>();
    for (;;) {
      const batch = await this.#all.readAll({ afterPosition: this.#reactPosition, limit: 1000 });
      if (batch.length === 0) break;
      for (const { position, event } of batch) {
        this.#reactPosition = position;
        if (!('caseId' in event)) continue;
        if (
          (event.type === 'CaseOpened' && event.payload.priority === 'urgent') ||
          (event.type === 'PriorityChanged' &&
            event.payload.to === 'urgent' &&
            event.payload.from !== 'urgent')
        ) {
          staffAlerts.set(`${event.caseId}|urgent|${event.seq}`, 'staff_urgent_ticket');
        }
        if (event.type === 'HandoverRequested') {
          staffAlerts.set(`${event.caseId}|handover|${event.seq}`, 'staff_handover');
        }
      }
    }
    const { svc } = await this.#service();
    for (const c of await svc.list()) {
      const known = new Set(
        c.affectedReservations
          .map((r) => r.reservationId)
          .filter((id) => this.#guestSeen.has(`${c.id}|${id}`)),
      );
      for (const seen of this.#seeGuests(c)) {
        // First sight (a new report, or a case Guest Communication just told them about) is
        // not a change: the guest already knows. Only later changes are announced.
        if (!seen.changed || !known.has(seen.reservationId)) continue;
        const resolved = seen.status === 'resolved';
        await this.#noticeInApp(svc, c, seen.reservationId, resolved ? 'resolution' : 'update');
        if (n) outgoing.push(this.#guestMessage(c, seen.reservationId, n));
      }
    }
    if (n) {
      for (const [key, kind] of staffAlerts) {
        const caseId = key.split('|')[0] ?? '';
        const c = await svc.get(caseId);
        if (c) outgoing.push(...this.#staffMessages(c, kind, key, n));
      }
      if (outgoing.length > 0) this.#deliver(n.notifier, outgoing);
    }
  }

  async #noticeInApp(
    svc: CaseService,
    c: Case,
    reservationId: string,
    kind: 'first_response' | 'update' | 'resolution',
  ): Promise<void> {
    if (isTerminal(c.status) && c.status !== 'closed') return;
    const r = await svc.execute({
      type: 'RecordGuestNotified',
      caseId: c.id,
      actor: SYSTEM_ACTOR,
      reservationId,
      kind,
      channel: 'app',
      templateKey: `guest_view:${kind}`,
    });
    if (!r.ok) this.#deps.logger.warn('guest notice not recorded', { errorCode: r.error.code });
    else for (const after of [r.value.case]) this.#seeGuests(after);
  }

  #guestMessage(c: Case, reservationId: string, n: NotificationOptions): Outgoing {
    const reservation = this.#data.reservation(reservationId);
    const email = (reservation?.guest as { email?: unknown } | undefined)?.email;
    const view = toGuestView(c, reservationId, { data: this.#data, incident: null });
    const id = `ntf-${c.id}-${c.version}-${reservationId}`;
    const attempt = {
      notificationId: id,
      kind: 'guest_status_changed' as const,
      audience: 'guest' as const,
      to: typeof email === 'string' && email.includes('@') ? hashAddress(email) : null,
      reservationId,
    };
    if (!view || typeof email !== 'string' || !email.includes('@')) {
      return { caseId: c.id, message: null, attempt };
    }
    const de = view.language === 'de';
    return {
      caseId: c.id,
      attempt,
      message: {
        id,
        kind: 'guest_status_changed',
        to: { email },
        locale: view.language,
        subject: de ? 'Neuigkeiten zu Ihrer Meldung' : 'An update on your request',
        text: [
          view.headline,
          view.nextStep,
          '',
          de
            ? 'Alle Details finden Sie in Ihrem persönlichen Gästelink.'
            : 'You can see every detail in your personal guest link.',
          '',
          'Arbio',
        ].join('\n'),
        link: `${n.publicBaseUrl}/s/${reservationId}`,
        ticketId: c.id,
      },
    };
  }

  #staffMessages(
    c: Case,
    kind: 'staff_urgent_ticket' | 'staff_handover',
    key: string,
    n: NotificationOptions,
  ): Outgoing[] {
    const id = `ntf-${key.replaceAll('|', '-')}`;
    const link = `${n.publicBaseUrl}/ops/tickets/${c.id}`;
    const subject =
      kind === 'staff_urgent_ticket' ? `Urgent ticket: ${c.title}` : `Handover: ${c.title}`;
    const text =
      kind === 'staff_urgent_ticket'
        ? `A ticket is urgent (${c.category.replaceAll('_', ' ')}). Open it: ${link}`
        : `A ticket was handed over${
            c.pendingHandover ? ` to ${c.pendingHandover.toTeam.replaceAll('_', ' ')}` : ''
          }. Open it: ${link}`;
    if (n.staffAlertEmails.length === 0) {
      return [
        {
          caseId: c.id,
          message: null,
          attempt: { notificationId: id, kind, audience: 'staff', to: null, reservationId: null },
        },
      ];
    }
    return n.staffAlertEmails.map((email, i) => ({
      caseId: c.id,
      attempt: {
        notificationId: `${id}-${i}`,
        kind,
        audience: 'staff' as const,
        to: hashAddress(email),
        reservationId: null,
      },
      message: {
        id: `${id}-${i}`,
        kind,
        to: { email },
        locale: 'en',
        subject: subject.slice(0, 200),
        text,
        link,
        ticketId: c.id,
      },
    }));
  }

  /** Sends off the write lock, then records every attempt on the ticket stream. */
  #deliver(notifier: Notifier, outgoing: readonly Outgoing[]): void {
    const run = async () => {
      const results: {
        o: Outgoing;
        delivered: boolean;
        reason: NotificationAttempt['reason'];
        channel: string;
      }[] = [];
      for (const o of outgoing) {
        if (!o.message) {
          results.push({ o, delivered: false, reason: 'no_address', channel: notifier.channel });
          continue;
        }
        try {
          const r = await notifier.send(o.message);
          results.push({
            o,
            delivered: r.delivered,
            reason: r.delivered ? null : r.reason,
            channel: r.channel,
          });
        } catch {
          results.push({ o, delivered: false, reason: 'error', channel: notifier.channel });
        }
      }
      await this.#serial(async () => {
        const { svc } = await this.#service();
        for (const { o, delivered, reason, channel } of results) {
          const r = await svc.execute({
            type: 'RecordNotificationAttempt',
            caseId: o.caseId,
            actor: SYSTEM_ACTOR,
            attempt: { ...o.attempt, delivered, reason, channel: channel.slice(0, 40) },
          });
          if (!r.ok)
            this.#deps.logger.warn('notification not recorded', { errorCode: r.error.code });
        }
        await this.#project();
      });
    };
    this.#deliveries = this.#deliveries.then(run, run).catch((error: unknown) =>
      this.#deps.logger.error('notification delivery failed', {
        errorName: error instanceof Error ? error.name : 'unknown',
      }),
    );
  }

  /** Resolves when every write and notification delivery started so far is done (tests). */
  async idle(): Promise<void> {
    await this.#serial(async () => undefined);
    await this.#deliveries;
    await this.#serial(async () => undefined);
  }
}

/** First 16 hex of sha256(lower-cased address): identifies a recipient without storing it. */
export const hashAddress = (email: string): string =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 16);

/** The request details worth keeping for GET /guest/requests (times, dates, nights only). */
/** Request details for the station stream: times, dates, nights and the item; never free text. */
const requestDetailsOf = (details: Intent['details']): RequestDetails => {
  const d = details ?? {};
  return {
    ...(d.requestedTime ? { requestedTime: d.requestedTime } : {}),
    ...(d.requestedDate ? { requestedDate: d.requestedDate } : {}),
    ...(typeof d.nights === 'number' ? { nights: d.nights } : {}),
    ...(d.untilDate ? { untilDate: d.untilDate } : {}),
    ...(d.item ? { item: d.item } : {}),
  };
};
