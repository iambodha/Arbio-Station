import {
  ActionExecutionConfirmedEventSchema,
  ActionExecutionFailedEventSchema,
  AutomationTierSchema,
  CONVERSATION_STREAM_EVENT_TYPES,
  DOMAIN_EVENT_TYPES,
  DomainEventSchema,
  defineTool,
  ESCALATION_REASONS,
  ExecutionProofSchema,
  eventEnvelope,
  RejectedToolReceiptSchema,
  SuccessfulToolReceiptSchema,
  TOOL_CATALOGUE,
  ToolIdSchema,
  ToolReceiptSchema,
  toolDefProblems,
} from '@arbio-station/contracts-core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ActionTypeSchema } from '../src/index.js';

describe('domain event catalogue (A-008)', () => {
  it('has unique <aggregate>.<fact> type names', () => {
    expect(new Set(DOMAIN_EVENT_TYPES).size).toBe(DOMAIN_EVENT_TYPES.length);
    for (const t of DOMAIN_EVENT_TYPES) expect(t, t).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('splits the action lifecycle and has the S2-relevant types', () => {
    for (const t of [
      'action.proposed',
      'action.authorized',
      'action.execution_started',
      'action.execution_confirmed',
      'action.execution_failed',
      'action.execution_unknown',
      'turn.accepted',
      'case.linked',
      'approval.required',
      'handoff.required',
      'run.started',
      'run.completed',
      'run.failed',
      'policy.evaluated',
      'verification.completed',
    ]) {
      expect(DOMAIN_EVENT_TYPES as readonly string[], t).toContain(t);
    }
  });

  it('has no bare "action.executed" (an execution without proof is not representable)', () => {
    expect(DOMAIN_EVENT_TYPES as readonly string[]).not.toContain('action.executed');
  });

  it('parses a confirmed execution only with a proof', () => {
    const base = {
      ...eventEnvelope('evt_01jdq7m3k2a9x8c7v6b5n4m3k2', 'action.execution_confirmed'),
      schemaVersion: 1,
      occurredAt: '2026-11-28T09:15:00.000Z',
      tenantId: 'ten_01jdq7m3k2a9x8c7v6b5n4m3k2',
      streamId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
      seq: 7,
      actor: { kind: 'system', id: 'job_runner', displayName: null },
      correlationId: 'req-01jdq7m3k2a9',
      causationId: null,
    };
    const receipt = {
      adapterId: 'maintenance.simulator',
      adapterMode: 'simulated',
      providerRef: 'wo-4711',
      receivedAt: '2026-11-28T09:15:00.000Z',
      status: 'accepted',
      result: { workOrderId: 'wo-4711' },
      evidenceId: null,
    };
    const ok = DomainEventSchema.safeParse({
      ...base,
      data: {
        actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
        caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
        executionId: 'tex_01jdq7m3k2a9x8c7v6b5n4m3k2',
        proof: { kind: 'receipt', receipt },
      },
    });
    expect(ok.success).toBe(true);
    const noProof = DomainEventSchema.safeParse({
      ...base,
      data: {
        actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
        caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
        executionId: 'tex_01jdq7m3k2a9x8c7v6b5n4m3k2',
      },
    });
    expect(noProof.success).toBe(false);
  });

  it('a rejected receipt never proves a confirmation; it belongs on execution_failed (A-008)', () => {
    const meta = {
      schemaVersion: 1,
      occurredAt: '2026-11-28T09:15:00.000Z',
      tenantId: 'ten_01jdq7m3k2a9x8c7v6b5n4m3k2',
      streamId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
      seq: 7,
      actor: { kind: 'system', id: 'job_runner', displayName: null },
      correlationId: 'req-01jdq7m3k2a9',
      causationId: null,
    };
    const ids = {
      actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
      caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
      executionId: 'tex_01jdq7m3k2a9x8c7v6b5n4m3k2',
    };
    const receipt = (status: string) => ({
      adapterId: 'maintenance.simulator',
      adapterMode: 'simulated',
      providerRef: 'wo-4711',
      receivedAt: '2026-11-28T09:15:00.000Z',
      status,
      result: null,
      evidenceId: null,
    });
    const confirmed = (status: string) => ({
      ...eventEnvelope('evt_01jdq7m3k2a9x8c7v6b5n4m3k2', 'action.execution_confirmed'),
      ...meta,
      data: { ...ids, proof: { kind: 'receipt', receipt: receipt(status) } },
    });
    const failed = (r: unknown) => ({
      ...eventEnvelope('evt_01jdq7m3k2a9x8c7v6b5n4m3k3', 'action.execution_failed'),
      ...meta,
      data: {
        ...ids,
        failure: { code: 'provider_rejected', message: 'Slot unavailable', retryable: false },
        receipt: r,
        willRetry: false,
      },
    });

    for (const ok of ['accepted', 'completed']) {
      expect(
        ExecutionProofSchema.safeParse({ kind: 'receipt', receipt: receipt(ok) }).success,
      ).toBe(true);
      expect(ActionExecutionConfirmedEventSchema.safeParse(confirmed(ok)).success, ok).toBe(true);
      expect(SuccessfulToolReceiptSchema.safeParse(receipt(ok)).success, ok).toBe(true);
    }
    expect(
      ExecutionProofSchema.safeParse({ kind: 'receipt', receipt: receipt('rejected') }).success,
    ).toBe(false);
    expect(ActionExecutionConfirmedEventSchema.safeParse(confirmed('rejected')).success).toBe(
      false,
    );
    expect(DomainEventSchema.safeParse(confirmed('rejected')).success).toBe(false);
    expect(SuccessfulToolReceiptSchema.safeParse(receipt('rejected')).success).toBe(false);

    expect(ActionExecutionFailedEventSchema.safeParse(failed(receipt('rejected'))).success).toBe(
      true,
    );
    expect(ActionExecutionFailedEventSchema.safeParse(failed(null)).success).toBe(true);
    expect(ActionExecutionFailedEventSchema.safeParse(failed(receipt('accepted'))).success).toBe(
      false,
    );
    expect(RejectedToolReceiptSchema.safeParse(receipt('completed')).success).toBe(false);
    expect(ToolReceiptSchema.safeParse(receipt('rejected')).success).toBe(true);
  });

  it('conversation stream carries the S2 types with one vocabulary', () => {
    for (const t of [
      'turn.accepted',
      'response.delta',
      'response.final',
      'clarification.required',
      'case.linked',
      'case.updated',
      'action.execution_confirmed',
      'action.execution_failed',
      'action.execution_unknown',
      'approval.required',
      'handoff.required',
      'run.failed',
      'run.completed',
    ]) {
      expect(CONVERSATION_STREAM_EVENT_TYPES as readonly string[], t).toContain(t);
    }
  });

  it('has exactly the A-020 escalation reasons (+ budget_exhausted from A-026)', () => {
    expect([...ESCALATION_REASONS].sort()).toEqual(
      [
        'low_confidence',
        'policy',
        'security',
        'safety',
        'repeated_failure',
        'conflicting_evidence',
        'guest_request',
        'provider_outage',
        'budget_exhausted',
      ].sort(),
    );
  });
});

describe('tool contract (A-007, P-003)', () => {
  it('classifies every legacy ActionType exactly once', () => {
    const legacy = TOOL_CATALOGUE.map((t) => t.legacyActionType).filter((x) => x !== null);
    expect(new Set(legacy).size).toBe(legacy.length);
    expect([...legacy].sort()).toEqual([...ActionTypeSchema.options].sort());
  });

  it('uses valid tool ids prefixed by their capability and known tiers', () => {
    for (const t of TOOL_CATALOGUE) {
      expect(ToolIdSchema.safeParse(t.toolId).success, t.toolId).toBe(true);
      expect(t.toolId.startsWith(`${t.capability}.`), t.toolId).toBe(true);
      expect(AutomationTierSchema.options).toContain(t.defaultTier);
    }
  });

  it('never lets money or access tools run fully automatically', () => {
    for (const t of TOOL_CATALOGUE.filter((x) => x.capability === 'payments')) {
      expect(['approval', 'human_only'], t.toolId).toContain(t.defaultTier);
    }
    for (const id of [
      'locks.remote_unlock',
      'locks.send_backup_key_code',
      'locks.release_backup_code',
    ]) {
      expect(TOOL_CATALOGUE.find((t) => t.toolId === id)?.defaultTier, id).toBe('approval');
    }
  });

  it('rejects tool definitions that break the contract', () => {
    const base = {
      id: 'comms.send_guest_message',
      version: 1,
      title: 'Send guest message',
      description: 'Templated message to the guest of the case.',
      capability: 'comms' as const,
      inputSchema: z.object({ templateKey: z.string() }),
      resultSchema: z.object({ messageSid: z.string() }),
      requiredScopes: ['actions:propose' as const],
      sideEffect: 'non_idempotent' as const,
      timeoutMs: 10_000,
      retryClass: 'reconcile_then_retry' as const,
      automationTier: 'safe_auto' as const,
      idempotencyKeyOf: (_: { templateKey: string }, actionId: string) => actionId,
    };
    expect(toolDefProblems(base)).toEqual([]);
    expect(() => defineTool(base)).not.toThrow();
    expect(toolDefProblems({ ...base, retryClass: 'safe_retry' })).toContain(
      'non_idempotent tools may not blindly retry (A-011)',
    );
    const { idempotencyKeyOf: _drop, ...noKey } = base;
    expect(toolDefProblems(noKey)).toContain('side-effecting tools need idempotencyKeyOf (A-010)');
    expect(() => defineTool({ ...base, id: 'pms.send_guest_message' })).toThrow();
  });
});
