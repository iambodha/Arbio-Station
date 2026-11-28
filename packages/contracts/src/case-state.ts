import { z } from 'zod';
import type { EscalationReason } from './escalation.js';
import { component } from './registry.js';

/**
 * The case state machine (A-012, ADR 0002).
 *
 *   new → investigating → executing → waiting → needs_human → verifying → resolved | failed | cancelled
 *
 * The arrow line is the typical path, not the only one: CASE_TRANSITIONS is the authority.
 * Invariants:
 * - `resolved` is reachable only from `verifying` (A-021: a verifier or explicit human override
 *   records a Resolution first; "message sent" can never resolve a case).
 * - Every non-terminal state has a next expected event with a deadline (A-017).
 * - Every non-terminal state may be cancelled (with a CancellationReason).
 * - `resolved` and `failed` can be reopened (→ investigating); `cancelled` is final.
 */
export const CASE_STATES = [
  'new',
  'investigating',
  'executing',
  'waiting',
  'needs_human',
  'verifying',
  'resolved',
  'failed',
  'cancelled',
] as const;

export const CaseStateSchema = component(
  'CaseState',
  z.enum(CASE_STATES),
  [
    'Case state (A-012).',
    'new = recorded, not yet planned;',
    'investigating = the agent (or a human) is gathering context / planning;',
    'executing = at least one authorized action is running;',
    'waiting = blocked on a named party or timer (see waitingOn, nextEvent);',
    'needs_human = a human must decide or act (see escalation);',
    'verifying = a fix is claimed; the problem-type verifier is checking the outcome;',
    'resolved = verified resolved (or explicit human override);',
    'failed = could not be resolved (terminal until reopened);',
    'cancelled = withdrawn / duplicate / not a problem (final).',
  ].join(' '),
);
export type CaseState = z.infer<typeof CaseStateSchema>;

export const TERMINAL_CASE_STATES: readonly CaseState[] = ['resolved', 'failed', 'cancelled'];

export const CASE_TRANSITIONS: Readonly<Record<CaseState, readonly CaseState[]>> = {
  new: ['investigating', 'needs_human', 'cancelled'],
  investigating: ['executing', 'waiting', 'needs_human', 'verifying', 'failed', 'cancelled'],
  executing: ['investigating', 'waiting', 'needs_human', 'verifying', 'failed', 'cancelled'],
  waiting: ['investigating', 'executing', 'needs_human', 'verifying', 'failed', 'cancelled'],
  needs_human: ['investigating', 'executing', 'waiting', 'verifying', 'failed', 'cancelled'],
  verifying: [
    'resolved',
    'investigating',
    'executing',
    'waiting',
    'needs_human',
    'failed',
    'cancelled',
  ],
  resolved: ['investigating'],
  failed: ['investigating'],
  cancelled: [],
};

/** True iff `from → to` is in CASE_TRANSITIONS. Self-transitions are never valid. */
export const canTransition = (from: CaseState, to: CaseState): boolean =>
  CASE_TRANSITIONS[from].includes(to);

export const nextCaseStates = (from: CaseState): readonly CaseState[] => CASE_TRANSITIONS[from];

export const isTerminalCaseState = (state: CaseState): boolean =>
  TERMINAL_CASE_STATES.includes(state);

/**
 * What must be recorded on the case when it ENTERS a state (checked by the case service, on
 * top of CASE_TRANSITIONS):
 * - escalation: an Escalation with a reason (A-020)
 * - waiting_on: a WaitingOn party
 * - next_event: a NextEvent with a deadline (A-017)
 * - active_action: at least one action authorized or executing
 * - resolution: a Resolution with verdict resolved (A-021)
 * - cancellation: a CancellationReason
 */
export type CaseStateRequirement =
  | 'escalation'
  | 'waiting_on'
  | 'next_event'
  | 'active_action'
  | 'resolution'
  | 'cancellation';

export const CASE_STATE_REQUIREMENTS: Readonly<Record<CaseState, readonly CaseStateRequirement[]>> =
  {
    new: ['next_event'],
    investigating: ['next_event'],
    executing: ['active_action', 'next_event'],
    waiting: ['waiting_on', 'next_event'],
    needs_human: ['escalation', 'next_event'],
    verifying: ['next_event'],
    resolved: ['resolution'],
    failed: [],
    cancelled: ['cancellation'],
  };

export const WaitingOnSchema = component(
  'WaitingOn',
  z.enum(['guest', 'external_party', 'owner', 'provider', 'internal_team', 'timer']),
  'Who/what a waiting case waits for.',
);
export type WaitingOn = z.infer<typeof WaitingOnSchema>;

export const CancellationReasonSchema = component(
  'CancellationReason',
  z.enum(['duplicate', 'not_a_problem', 'guest_withdrew', 'reservation_cancelled', 'other']),
  'Why a case was cancelled.',
);
export type CancellationReason = z.infer<typeof CancellationReasonSchema>;

/** Who drives the case: the agent, the agent proposing to a human, or a human only (S-010). */
export const AgentModeSchema = component(
  'AgentMode',
  z.enum(['autonomous', 'assist', 'paused']),
  'autonomous = agent plans and runs policy-allowed actions; assist = agent only proposes; paused = a human took over, agent does nothing until resumed.',
);
export type AgentMode = z.infer<typeof AgentModeSchema>;

// ---------------------------------------------------------------------------------------------
// Migration from packages/tickets (S1 §3). W3 migrates; this table is the contract for it.
// ---------------------------------------------------------------------------------------------

/** packages/tickets CaseStatus values (domain/enums.ts). test/legacy.test.ts keeps this exact. */
export const LEGACY_TICKET_STATUSES = [
  'open',
  'in_progress',
  'awaiting_approval',
  'waiting_on_guest',
  'waiting_on_external',
  'fix_reported',
  'resolved_pending_guest_notice',
  'closed',
  'cancelled',
  'merged',
] as const;
export type LegacyTicketStatus = (typeof LEGACY_TICKET_STATUSES)[number];

export interface LegacyStatusMapping {
  readonly state: CaseState;
  readonly waitingOn?: WaitingOn;
  readonly escalationReason?: EscalationReason;
  readonly cancellationReason?: CancellationReason;
  readonly note: string;
}

export const LEGACY_STATUS_MAPPING: Readonly<Record<LegacyTicketStatus, LegacyStatusMapping>> = {
  open: { state: 'new', note: 'Recorded, not yet worked.' },
  in_progress: {
    state: 'investigating',
    note: 'Use executing instead when an action of the case has an execution in flight.',
  },
  awaiting_approval: {
    state: 'needs_human',
    escalationReason: 'policy',
    note: 'An approval is pending; migrate the pending action to an Approval.',
  },
  waiting_on_guest: { state: 'waiting', waitingOn: 'guest', note: 'Waiting for the guest.' },
  waiting_on_external: {
    state: 'waiting',
    waitingOn: 'external_party',
    note: 'Waiting for technician / building management / partner.',
  },
  fix_reported: {
    state: 'verifying',
    note: 'A fix was reported; the verifier must confirm (a bot report alone never resolves).',
  },
  resolved_pending_guest_notice: {
    state: 'verifying',
    note: 'Legacy treated the fix as confirmed without a verifier or delivery receipt; re-verify.',
  },
  closed: { state: 'resolved', note: 'Create a Resolution with method human_override (legacy).' },
  cancelled: { state: 'cancelled', cancellationReason: 'other', note: 'Cancelled.' },
  merged: {
    state: 'cancelled',
    cancellationReason: 'duplicate',
    note: 'True duplicate: move its problems/conversations to the surviving case first.',
  },
};

/** Legacy WaitingOn (packages/tickets) → new WaitingOn; null = no waiting party. */
export const LEGACY_WAITING_ON_MAPPING: Readonly<Record<string, WaitingOn | null>> = {
  team: 'internal_team',
  guest: 'guest',
  approval: null,
  owner_consent: 'owner',
  external_party: 'external_party',
  none: null,
};

export const mapLegacyStatus = (
  status: LegacyTicketStatus,
  opts: { readonly executionInFlight?: boolean } = {},
): LegacyStatusMapping => {
  const mapped = LEGACY_STATUS_MAPPING[status];
  return status === 'in_progress' && opts.executionInFlight
    ? { ...mapped, state: 'executing' }
    : mapped;
};
