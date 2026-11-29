import { z } from 'zod';
import { component } from './registry.js';

/**
 * Action lifecycle (A-008, ADR 0003). Events:
 *   action.proposed → (policy.evaluated) → [approval.required → approval.decided] →
 *   action.authorized → action.execution_started →
 *   action.execution_confirmed | action.execution_failed | action.execution_unknown
 *
 * `confirmed` needs an ExecutionProof (adapter receipt or explicit human assertion).
 * `provider_pending` is a provider-accepted request awaiting a callback, never a completed effect.
 * `unknown` (timeout / connection lost after the request left) is NEVER success: the job
 * reconciles with the provider before any retry (A-011).
 */
export const ACTION_STATES = [
  'proposed',
  'awaiting_approval',
  'authorized',
  'rejected',
  'executing',
  'provider_pending',
  'confirmed',
  'failed',
  'unknown',
  'cancelled',
] as const;

export const ActionStateSchema = component(
  'ActionState',
  z.enum(ACTION_STATES),
  'Lifecycle state of an action (A-008).',
);
export type ActionState = z.infer<typeof ActionStateSchema>;

export const ACTION_TRANSITIONS: Readonly<Record<ActionState, readonly ActionState[]>> = {
  proposed: ['awaiting_approval', 'authorized', 'rejected', 'cancelled'],
  awaiting_approval: ['authorized', 'rejected', 'cancelled'],
  authorized: ['executing', 'cancelled'],
  executing: ['provider_pending', 'confirmed', 'failed', 'unknown'],
  provider_pending: ['confirmed', 'failed', 'unknown'],
  unknown: ['provider_pending', 'confirmed', 'failed', 'executing'],
  failed: ['executing', 'cancelled'],
  confirmed: [],
  rejected: [],
  cancelled: [],
};

export const canTransitionAction = (from: ActionState, to: ActionState): boolean =>
  ACTION_TRANSITIONS[from].includes(to);

export const TERMINAL_ACTION_STATES: readonly ActionState[] = [
  'confirmed',
  'rejected',
  'cancelled',
];

/** packages/tickets ActionState → ActionState (S1 §3, defect #1/#2). */
export const legacyActionState = (
  state: 'proposed' | 'approved' | 'rejected' | 'executed',
  opts: { readonly needsApproval: boolean; readonly executedByStaff: boolean },
): ActionState => {
  switch (state) {
    case 'proposed':
      return opts.needsApproval ? 'awaiting_approval' : 'proposed';
    case 'approved':
      return 'authorized';
    case 'rejected':
      return 'rejected';
    case 'executed':
      // Legacy "executed" carried no receipt. Staff "execute" becomes a human assertion
      // (confirmed); system auto-execution proved nothing happened, so it is unknown.
      return opts.executedByStaff ? 'confirmed' : 'unknown';
  }
};
