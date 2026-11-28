import type {
  AgentRun,
  AgentRunStep,
  AgentStreamEvent,
  DomainEvent,
  EvidenceItem,
  RequestContext,
  TenantId,
} from '@arbio-station/contracts';
import type { RunEventSink } from './ports.js';

/**
 * Persistence port for agent runs, their trace steps and stream frames (O-002). W1 provides a
 * Postgres implementation (tables agent_runs / agent_run_steps / agent_run_frames); this
 * in-memory store backs tests and single-process dev. `subscribe` lets streams wait for frames.
 */
export interface RunStore {
  save(run: AgentRun): Promise<void>;
  get(tenantId: TenantId, runId: string): Promise<AgentRun | null>;
  list(tenantId: TenantId, filter: { readonly caseId?: string | null }): Promise<AgentRun[]>;
  appendStep(runId: string, step: AgentRunStep): Promise<void>;
  steps(runId: string): Promise<AgentRunStep[]>;
  setEvidence(runId: string, evidence: readonly EvidenceItem[]): Promise<void>;
  evidence(runId: string): Promise<EvidenceItem[]>;
  appendFrame(runId: string, frame: AgentStreamEvent): Promise<void>;
  frames(runId: string): Promise<AgentStreamEvent[]>;
  subscribe(runId: string, listener: (frame: AgentStreamEvent) => void): () => void;
}

export const createInMemoryRunStore = (): RunStore => {
  const runs = new Map<string, AgentRun>();
  const steps = new Map<string, AgentRunStep[]>();
  const frames = new Map<string, AgentStreamEvent[]>();
  const evidence = new Map<string, EvidenceItem[]>();
  const listeners = new Map<string, Set<(f: AgentStreamEvent) => void>>();
  return {
    async save(run) {
      runs.set(run.id, structuredClone(run));
    },
    async get(tenantId, runId) {
      const r = runs.get(runId);
      return r && r.tenantId === tenantId ? structuredClone(r) : null;
    },
    async list(tenantId, filter) {
      return [...runs.values()]
        .filter((r) => r.tenantId === tenantId)
        .filter((r) => !filter.caseId || r.caseId === filter.caseId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((r) => structuredClone(r));
    },
    async appendStep(runId, step) {
      steps.set(runId, [...(steps.get(runId) ?? []), step]);
    },
    async steps(runId) {
      return [...(steps.get(runId) ?? [])];
    },
    async setEvidence(runId, items) {
      evidence.set(runId, [...items]);
    },
    async evidence(runId) {
      return [...(evidence.get(runId) ?? [])];
    },
    async appendFrame(runId, frame) {
      frames.set(runId, [...(frames.get(runId) ?? []), frame]);
      for (const l of listeners.get(runId) ?? []) l(frame);
    },
    async frames(runId) {
      return [...(frames.get(runId) ?? [])];
    },
    subscribe(runId, listener) {
      const set = listeners.get(runId) ?? new Set();
      set.add(listener);
      listeners.set(runId, set);
      return () => set.delete(listener);
    },
  };
};

/** Collects run.* domain events in memory (tests; W1 wires the real event store). */
export const createInMemoryEventSink = (): RunEventSink & { readonly events: DomainEvent[] } => {
  const events: DomainEvent[] = [];
  return {
    events,
    async publish(_ctx: RequestContext, event: DomainEvent) {
      events.push(event);
    },
  };
};
