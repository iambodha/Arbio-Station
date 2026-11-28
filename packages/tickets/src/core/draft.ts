import type { Case } from '../domain/case.js';
import { type Actor, actorIdOf, auditOf } from '../domain/common.js';
import type { CaseStatus } from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import type { CaseEvent, CaseEventType, PayloadOf } from '../domain/events.js';
import { canTransition } from '../domain/status.js';
import { evolve } from './evolve.js';

/**
 * A working copy used while deciding: every emitted event is applied immediately, so later
 * rules in the same decision see the effect of earlier ones. The result is the event list.
 */
export class Draft {
  #state: Case | null;
  #approvedBy: string | null = null;
  readonly events: CaseEvent[] = [];

  constructor(
    state: Case | null,
    readonly caseId: string,
    readonly actor: Actor,
    readonly occurredAt: string,
  ) {
    this.#state = state;
  }

  get exists(): boolean {
    return this.#state !== null;
  }

  get state(): Case {
    if (!this.#state) throw new Error(`Case ${this.caseId} does not exist yet`);
    return this.#state;
  }

  /**
   * Runs `fn` with `approvedBy` stamped on every event it emits (unless an emit names its own).
   * Used when a bot/system executes what a human approved: the action and its consequences
   * all carry that human's staffId.
   */
  approvedBy<R>(staffId: string | null, fn: () => R): R {
    const previous = this.#approvedBy;
    this.#approvedBy = staffId;
    try {
      return fn();
    } finally {
      this.#approvedBy = previous;
    }
  }

  emit<T extends CaseEventType>(
    type: T,
    payload: PayloadOf<T>,
    opts: {
      readonly timerKey?: string;
      readonly actor?: Actor;
      /** staffId of the human who approved what an agent/system actor now does. */
      readonly approvedBy?: string | null;
    } = {},
  ): void {
    const actor = opts.actor ?? this.actor;
    const seq = (this.#state?.version ?? 0) + 1;
    const { sessionId, mfaVerified } = auditOf(actor);
    const event = {
      eventId: `${this.caseId}:${seq}`,
      caseId: this.caseId,
      seq,
      type,
      payload,
      source: actor.source,
      actorId: actorIdOf(actor),
      sessionId,
      mfaVerified,
      approvedBy: opts.approvedBy ?? this.#approvedBy ?? null,
      occurredAt: this.occurredAt,
      timerKey: opts.timerKey ?? null,
    } as unknown as CaseEvent;
    this.#state = evolve(this.#state, event);
    this.events.push(event);
  }

  /** Emits StatusChanged if needed. Invalid transitions become a typed error. */
  moveTo(to: CaseStatus, reason: string): DomainError | null {
    const from = this.state.status;
    if (from === to) return null;
    if (!canTransition(from, to)) {
      return domainError('INVALID_TRANSITION', `Cannot go from ${from} to ${to}`, { from, to });
    }
    this.emit('StatusChanged', { from, to, reason });
    return null;
  }
}
