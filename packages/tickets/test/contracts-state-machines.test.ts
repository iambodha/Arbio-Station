import {
  ACTION_EVENT_STATE,
  ACTION_STATES,
  ACTION_TRANSITIONS,
  CASE_STATE_REQUIREMENTS,
  CASE_STATES,
  CASE_TRANSITIONS,
  type CaseState,
  canTransition,
  canTransitionAction,
  isTerminalCaseState,
  LEGACY_STATUS_MAPPING,
  LEGACY_TICKET_STATUSES,
  LEGACY_WAITING_ON_MAPPING,
  legacyActionState,
  mapLegacyStatus,
  TERMINAL_CASE_STATES,
} from '@arbio-station/contracts-core';
import { describe, expect, it } from 'vitest';
import { CaseStatusSchema, ActionStateSchema as LegacyActionStateSchema } from '../src/index.js';

const reachableFrom = (start: CaseState): Set<CaseState> => {
  const seen = new Set<CaseState>([start]);
  const queue: CaseState[] = [start];
  while (queue.length > 0) {
    const s = queue.shift() as CaseState;
    for (const n of CASE_TRANSITIONS[s]) {
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return seen;
};

describe('case state machine (A-012)', () => {
  it('has exactly the blueprint states', () => {
    expect([...CASE_STATES]).toEqual([
      'new',
      'investigating',
      'executing',
      'waiting',
      'needs_human',
      'verifying',
      'resolved',
      'failed',
      'cancelled',
    ]);
    expect(Object.keys(CASE_TRANSITIONS).sort()).toEqual([...CASE_STATES].sort());
    expect(Object.keys(CASE_STATE_REQUIREMENTS).sort()).toEqual([...CASE_STATES].sort());
  });

  it('rejects self transitions and unknown moves', () => {
    for (const s of CASE_STATES) expect(canTransition(s, s), s).toBe(false);
    expect(canTransition('new', 'resolved')).toBe(false);
    expect(canTransition('cancelled', 'investigating')).toBe(false);
    expect(canTransition('new', 'investigating')).toBe(true);
  });

  it('reaches resolved only from verifying (A-021)', () => {
    for (const s of CASE_STATES) expect(canTransition(s, 'resolved'), s).toBe(s === 'verifying');
  });

  it('lets every non-terminal state be cancelled, and cancelled is final', () => {
    for (const s of CASE_STATES.filter((x) => !isTerminalCaseState(x))) {
      expect(canTransition(s, 'cancelled'), s).toBe(true);
    }
    expect(CASE_TRANSITIONS.cancelled).toEqual([]);
    expect([...TERMINAL_CASE_STATES].sort()).toEqual(['cancelled', 'failed', 'resolved']);
  });

  it('reopens resolved and failed cases into investigating only', () => {
    expect(CASE_TRANSITIONS.resolved).toEqual(['investigating']);
    expect(CASE_TRANSITIONS.failed).toEqual(['investigating']);
  });

  it('reaches every state from new and can always end', () => {
    expect(reachableFrom('new').size).toBe(CASE_STATES.length);
    for (const s of CASE_STATES.filter((x) => !isTerminalCaseState(x))) {
      const reach = reachableFrom(s);
      expect(reach.has('resolved') && reach.has('cancelled'), s).toBe(true);
    }
  });

  it('requires a next event in every non-terminal state (A-017) and an escalation for needs_human', () => {
    for (const s of CASE_STATES.filter((x) => !isTerminalCaseState(x))) {
      expect(CASE_STATE_REQUIREMENTS[s], s).toContain('next_event');
    }
    expect(CASE_STATE_REQUIREMENTS.needs_human).toContain('escalation');
    expect(CASE_STATE_REQUIREMENTS.resolved).toEqual(['resolution']);
  });
});

describe('legacy migration (packages/tickets → contracts)', () => {
  it('maps every packages/tickets CaseStatus', () => {
    expect([...LEGACY_TICKET_STATUSES].sort()).toEqual([...CaseStatusSchema.options].sort());
    for (const s of LEGACY_TICKET_STATUSES) {
      expect(CASE_STATES).toContain(LEGACY_STATUS_MAPPING[s].state);
    }
  });

  it('never maps a legacy status straight into resolved without a resolution, except closed', () => {
    const resolved = LEGACY_TICKET_STATUSES.filter(
      (s) => LEGACY_STATUS_MAPPING[s].state === 'resolved',
    );
    expect(resolved).toEqual(['closed']);
    expect(mapLegacyStatus('resolved_pending_guest_notice').state).toBe('verifying');
    expect(mapLegacyStatus('in_progress', { executionInFlight: true }).state).toBe('executing');
    expect(mapLegacyStatus('merged').cancellationReason).toBe('duplicate');
  });

  it('maps legacy waitingOn values', () => {
    expect(Object.keys(LEGACY_WAITING_ON_MAPPING).sort()).toEqual(
      ['approval', 'external_party', 'guest', 'none', 'owner_consent', 'team'].sort(),
    );
  });

  it('never turns a receipt-less legacy "executed" by the system into confirmed (A-008)', () => {
    expect(LegacyActionStateSchema.options.sort()).toEqual(
      ['approved', 'executed', 'proposed', 'rejected'].sort(),
    );
    expect(legacyActionState('executed', { needsApproval: false, executedByStaff: false })).toBe(
      'unknown',
    );
    expect(legacyActionState('executed', { needsApproval: true, executedByStaff: true })).toBe(
      'confirmed',
    );
    expect(legacyActionState('proposed', { needsApproval: true, executedByStaff: false })).toBe(
      'awaiting_approval',
    );
  });
});

describe('action lifecycle (A-008, A-011)', () => {
  it('covers every action state', () => {
    expect(Object.keys(ACTION_TRANSITIONS).sort()).toEqual([...ACTION_STATES].sort());
  });

  it('reaches confirmed only after an executing, pending or unknown provider request', () => {
    for (const s of ACTION_STATES) {
      expect(canTransitionAction(s, 'confirmed'), s).toBe(
        s === 'executing' || s === 'provider_pending' || s === 'unknown',
      );
    }
  });

  it('never goes straight from proposed/authorized to confirmed', () => {
    expect(canTransitionAction('proposed', 'confirmed')).toBe(false);
    expect(canTransitionAction('authorized', 'confirmed')).toBe(false);
  });

  it('follows the event sequence proposed → authorized → started → confirmed/failed/unknown', () => {
    const path = [
      'action.proposed',
      'action.authorized',
      'action.execution_started',
      'action.execution_unknown',
      'action.execution_confirmed',
    ].map((t) => ACTION_EVENT_STATE[t]);
    for (let i = 1; i < path.length; i++) {
      expect(
        canTransitionAction(path[i - 1] as never, path[i] as never),
        `${path[i - 1]}→${path[i]}`,
      ).toBe(true);
    }
  });
});
