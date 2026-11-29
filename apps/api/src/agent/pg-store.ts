import {
  type ActorRef,
  type AgentRun,
  AgentRunSchema,
  type AgentRunStep,
  AgentRunStepSchema,
  type AgentStreamEvent,
  AgentStreamEventSchema,
  type ConversationTurn,
  ConversationTurnSchema,
  EvidenceItemSchema,
  eventEnvelope,
  type TenantId,
} from '@arbio-station/contracts';
import { and, asc, desc, eq, gt, inArray, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import type { RunStore } from './run-store.js';
import { agentCopilotTurns, agentRunFrames, agentRunSteps, agentRuns } from './schema.js';

const ACTIVE = ['queued', 'running', 'waiting'] as const;

const actorKey = (ref: ActorRef): string => `${ref.kind}:${ref.id}`;

/** Which runs' frames a stream carries (all within one tenant). */
export interface RunFrameFilter {
  readonly tenantId: TenantId;
  readonly runId?: string;
  readonly caseId?: string;
  /** Only copilot runs requested by this actor (a staff member's own copilot conversation). */
  readonly copilotOf?: ActorRef;
}

export const runMatches = (run: AgentRun, f: RunFrameFilter): boolean =>
  run.tenantId === f.tenantId &&
  (!f.runId || run.id === f.runId) &&
  (!f.caseId || run.caseId === f.caseId) &&
  (!f.copilotOf ||
    (run.trigger.kind === 'copilot_message' &&
      actorKey(run.requestedBy) === actorKey(f.copilotOf)));

export interface InterruptedRun {
  readonly run: AgentRun;
  readonly frame: AgentStreamEvent;
}

/** The Postgres RunStore plus what streams and restart recovery need. */
export interface DurableRunStore extends RunStore {
  /** Frames of the runs matching `filter` after the frame `cursor` (from the start when unknown), in append order. */
  replay(filter: RunFrameFilter, cursor: string | undefined): Promise<AgentStreamEvent[]>;
  /**
   * Ends runs that no process can still be executing: a run aborts itself at its wall-clock
   * budget, so an unfinished run older than startedAt + budget.wallClockMs + graceMs was lost
   * with its process (restart, crash). Each becomes `failed` (error `interrupted`) with a
   * terminal run.failed frame, in one transaction guarded by its status (a run that finished
   * meanwhile is left alone). Returns what was written so live streams can be told.
   */
  interruptOrphans(options: {
    readonly now: Date;
    readonly graceMs: number;
    readonly runId?: string;
  }): Promise<InterruptedRun[]>;
}

const frameSeqOf = (frameId: string): number => Number(frameId.slice(frameId.lastIndexOf(':') + 1));

/** Durable agent runs, steps, evidence and frames (tables of agent/schema.ts). */
export const createPostgresRunStore = (db: Db): DurableRunStore => {
  const listeners = new Map<string, Set<(f: AgentStreamEvent) => void>>();
  const notify = (runId: string, frame: AgentStreamEvent) => {
    for (const l of listeners.get(runId) ?? []) {
      try {
        l(frame);
      } catch {
        // A broken listener must not fail the run.
      }
    }
  };
  const rowOf = (run: AgentRun) => ({
    runId: run.id,
    tenantId: run.tenantId,
    caseId: run.caseId,
    status: run.status,
    triggerKind: run.trigger.kind,
    requestedBy: actorKey(run.requestedBy),
    createdAt: run.createdAt,
    run,
  });
  const parseRun = (raw: unknown) => AgentRunSchema.parse(raw);

  return {
    async save(run) {
      const row = rowOf(run);
      // A finished run is never overwritten (e.g. by a late writer after restart recovery).
      await db
        .insert(agentRuns)
        .values(row)
        .onConflictDoUpdate({
          target: agentRuns.runId,
          set: { status: row.status, run: row.run, caseId: row.caseId },
          setWhere: sql`${agentRuns.status} NOT IN ('completed', 'failed', 'cancelled')`,
        });
    },
    async get(tenantId, runId) {
      const [row] = await db
        .select({ run: agentRuns.run })
        .from(agentRuns)
        .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.runId, runId)))
        .limit(1);
      return row ? parseRun(row.run) : null;
    },
    async list(tenantId, filter) {
      const conditions: SQL[] = [eq(agentRuns.tenantId, tenantId)];
      if (filter.caseId) conditions.push(eq(agentRuns.caseId, filter.caseId));
      const rows = await db
        .select({ run: agentRuns.run })
        .from(agentRuns)
        .where(and(...conditions))
        .orderBy(asc(agentRuns.createdAt), asc(agentRuns.runId));
      return rows.map((r) => parseRun(r.run));
    },
    async appendStep(runId, step) {
      await db.insert(agentRunSteps).values({ runId, seq: step.seq, step });
    },
    async steps(runId) {
      const rows = await db
        .select({ step: agentRunSteps.step })
        .from(agentRunSteps)
        .where(eq(agentRunSteps.runId, runId))
        .orderBy(asc(agentRunSteps.seq));
      return rows.map((r) => AgentRunStepSchema.parse(r.step));
    },
    async setEvidence(runId, evidence) {
      await db
        .update(agentRuns)
        .set({ evidence: [...evidence] })
        .where(eq(agentRuns.runId, runId));
    },
    async evidence(runId) {
      const [row] = await db
        .select({ evidence: agentRuns.evidence })
        .from(agentRuns)
        .where(eq(agentRuns.runId, runId))
        .limit(1);
      return (row?.evidence ?? []).map((e) => EvidenceItemSchema.parse(e));
    },
    async appendFrame(runId, frame) {
      await db.insert(agentRunFrames).values({ runId, frameId: frame.id, frame });
      notify(runId, frame);
    },
    async frames(runId) {
      const rows = await db
        .select({ frame: agentRunFrames.frame })
        .from(agentRunFrames)
        .where(eq(agentRunFrames.runId, runId))
        .orderBy(asc(agentRunFrames.position));
      return rows.map((r) => AgentStreamEventSchema.parse(r.frame));
    },
    subscribe(runId, listener) {
      const set = listeners.get(runId) ?? new Set();
      set.add(listener);
      listeners.set(runId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(runId);
      };
    },
    async replay(filter, cursor) {
      const conditions: SQL[] = [eq(agentRuns.tenantId, filter.tenantId)];
      if (filter.runId) conditions.push(eq(agentRunFrames.runId, filter.runId));
      if (filter.caseId) conditions.push(eq(agentRuns.caseId, filter.caseId));
      if (filter.copilotOf) {
        conditions.push(
          eq(agentRuns.triggerKind, 'copilot_message'),
          eq(agentRuns.requestedBy, actorKey(filter.copilotOf)),
        );
      }
      if (cursor) {
        const [at] = await db
          .select({ position: agentRunFrames.position })
          .from(agentRunFrames)
          .where(eq(agentRunFrames.frameId, cursor))
          .limit(1);
        if (at) conditions.push(gt(agentRunFrames.position, at.position));
      }
      const rows = await db
        .select({ frame: agentRunFrames.frame })
        .from(agentRunFrames)
        .innerJoin(agentRuns, eq(agentRuns.runId, agentRunFrames.runId))
        .where(and(...conditions))
        .orderBy(asc(agentRunFrames.position));
      return rows.map((r) => AgentStreamEventSchema.parse(r.frame));
    },
    async interruptOrphans({ now, graceMs, runId }) {
      const conditions: SQL[] = [inArray(agentRuns.status, [...ACTIVE])];
      if (runId) conditions.push(eq(agentRuns.runId, runId));
      const rows = await db
        .select({ run: agentRuns.run })
        .from(agentRuns)
        .where(and(...conditions));
      const out: InterruptedRun[] = [];
      for (const { run: raw } of rows) {
        const run = parseRun(raw);
        const startedMs = Date.parse(run.startedAt ?? run.createdAt);
        if (startedMs + run.budget.wallClockMs + graceMs > now.getTime()) continue;
        const at = now.toISOString();
        const final = AgentRunSchema.parse({
          ...run,
          status: 'failed',
          finishedAt: at,
          outcome: {
            ...run.outcome,
            summary: null,
            error: {
              code: 'interrupted',
              message: 'The run stopped before it finished (service restart); start it again.',
            },
          },
        });
        const written = await db.transaction(async (tx) => {
          const updated = await tx
            .update(agentRuns)
            .set({ status: final.status, run: final })
            .where(and(eq(agentRuns.runId, run.id), eq(agentRuns.status, run.status)))
            .returning({ runId: agentRuns.runId });
          if (updated.length === 0) return null;
          const [last] = await tx
            .select({ frameId: agentRunFrames.frameId })
            .from(agentRunFrames)
            .where(eq(agentRunFrames.runId, run.id))
            .orderBy(desc(agentRunFrames.position))
            .limit(1);
          const seq = (last ? frameSeqOf(last.frameId) : 0) + 1;
          const frame = AgentStreamEventSchema.parse({
            data: { run: final },
            ...eventEnvelope(`${run.id}:${String(seq).padStart(6, '0')}`, 'run.failed'),
            occurredAt: at,
          });
          await tx.insert(agentRunFrames).values({ runId: run.id, frameId: frame.id, frame });
          return frame;
        });
        if (!written) continue;
        notify(run.id, written);
        out.push({ run: final, frame: written });
      }
      return out;
    },
  };
};

export interface CopilotCitation {
  readonly evidenceId: string;
  readonly sourceId: string;
  readonly title: string;
}

export interface CopilotTurnMeta {
  readonly runId?: string | null | undefined;
  readonly citations?: readonly CopilotCitation[] | undefined;
  readonly steps?: readonly AgentRunStep[] | undefined;
  readonly unsupportedClaims?: readonly string[] | undefined;
  readonly proposedActionIds?: readonly string[] | undefined;
}

export type CopilotTurn = ConversationTurn & CopilotTurnMeta;

const CopilotCitationSchema = z.object({
  evidenceId: z.string(),
  sourceId: z.string(),
  title: z.string(),
});

const parseStoredCitations = (raw: unknown): CopilotCitation[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const parsed = z.array(CopilotCitationSchema).safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

const parseStoredSteps = (raw: unknown): AgentRunStep[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const parsed = z.array(AgentRunStepSchema).safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

const parseStringArray = (raw: unknown): string[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const parsed = z.array(z.string()).safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

/** The case copilot transcript store (agent_copilot_turns). */
export interface CopilotTurnStore {
  turns(tenantId: TenantId, conversationId: string): Promise<CopilotTurn[]>;
  /**
   * Inserts a staff turn unless its (conversation, turn id) exists: atomic acceptance of a
   * clientMessageId. When it exists, returns its run id (null = its run is still being started).
   */
  accept(
    tenantId: TenantId,
    turn: ConversationTurn,
  ): Promise<
    { readonly created: true } | { readonly created: false; readonly runId: string | null }
  >;
  attachRun(
    tenantId: TenantId,
    conversationId: string,
    turnId: string,
    runId: string,
  ): Promise<void>;
  /** Drops an accepted turn whose run could not be started (the client may retry). */
  release(tenantId: TenantId, conversationId: string, turnId: string): Promise<void>;
  /** Adds a turn (the assistant's answer, with citations, steps and runId) unless already present. */
  add(
    tenantId: TenantId,
    turn: ConversationTurn & Partial<CopilotTurnMeta>,
    runId: string | null,
    meta?: CopilotTurnMeta,
  ): Promise<void>;
}

export const createPostgresCopilotTurns = (db: Db): CopilotTurnStore => {
  const key = (tenantId: TenantId, conversationId: string, turnId: string) =>
    and(
      eq(agentCopilotTurns.tenantId, tenantId),
      eq(agentCopilotTurns.conversationId, conversationId),
      eq(agentCopilotTurns.turnId, turnId),
    );
  const insert = (tenantId: TenantId, turn: ConversationTurn, runId: string | null) =>
    db
      .insert(agentCopilotTurns)
      .values({ tenantId, conversationId: turn.conversationId, turnId: turn.id, runId, turn })
      .onConflictDoNothing()
      .returning({ position: agentCopilotTurns.position });

  const loadRunExtras = async (
    runIds: readonly string[],
  ): Promise<{
    frames: Map<
      string,
      {
        citations: CopilotCitation[];
        unsupportedClaims: string[];
        proposedActionIds: string[];
      }
    >;
    steps: Map<string, AgentRunStep[]>;
  }> => {
    const frames = new Map<
      string,
      {
        citations: CopilotCitation[];
        unsupportedClaims: string[];
        proposedActionIds: string[];
      }
    >();
    const steps = new Map<string, AgentRunStep[]>();
    if (runIds.length === 0) return { frames, steps };
    const [frameRows, stepRows] = await Promise.all([
      db
        .select({ runId: agentRunFrames.runId, frame: agentRunFrames.frame })
        .from(agentRunFrames)
        .where(inArray(agentRunFrames.runId, [...runIds]))
        .orderBy(asc(agentRunFrames.position)),
      db
        .select({ runId: agentRunSteps.runId, step: agentRunSteps.step })
        .from(agentRunSteps)
        .where(inArray(agentRunSteps.runId, [...runIds]))
        .orderBy(asc(agentRunSteps.seq)),
    ]);
    for (const row of frameRows) {
      const parsed = AgentStreamEventSchema.safeParse(row.frame);
      if (parsed.success && parsed.data.type === 'copilot.message') {
        frames.set(row.runId, {
          citations: parsed.data.data.citations,
          unsupportedClaims: parsed.data.data.unsupportedClaims,
          proposedActionIds: parsed.data.data.proposedActionIds,
        });
      }
    }
    for (const row of stepRows) {
      const parsed = AgentRunStepSchema.safeParse(row.step);
      if (!parsed.success) continue;
      const list = steps.get(row.runId) ?? [];
      list.push(parsed.data);
      steps.set(row.runId, list);
    }
    return { frames, steps };
  };

  return {
    async turns(tenantId, conversationId) {
      const rows = await db
        .select({ turn: agentCopilotTurns.turn, runId: agentCopilotTurns.runId })
        .from(agentCopilotTurns)
        .where(
          and(
            eq(agentCopilotTurns.tenantId, tenantId),
            eq(agentCopilotTurns.conversationId, conversationId),
          ),
        )
        .orderBy(asc(agentCopilotTurns.position));
      const decoded = rows.map((r) => {
        const base = ConversationTurnSchema.parse(r.turn);
        const raw = (typeof r.turn === 'object' && r.turn !== null ? r.turn : {}) as Record<
          string,
          unknown
        >;
        const effectiveRunId =
          r.runId ??
          (typeof raw.runId === 'string' ? raw.runId : null) ??
          (base.speaker === 'assistant' && base.speakerRef.kind === 'agent'
            ? base.speakerRef.id
            : null);
        return {
          base,
          effectiveRunId,
          citations: parseStoredCitations(raw.citations),
          steps: parseStoredSteps(raw.steps),
          unsupportedClaims: parseStringArray(raw.unsupportedClaims),
          proposedActionIds: parseStringArray(raw.proposedActionIds),
        };
      });
      const hydrateIds = [
        ...new Set(
          decoded
            .filter(
              (d) =>
                d.base.speaker === 'assistant' &&
                d.effectiveRunId !== null &&
                (d.citations === undefined || d.steps === undefined),
            )
            .map((d) => d.effectiveRunId as string),
        ),
      ];
      const hydrated = await loadRunExtras(hydrateIds);
      return decoded.map((d): CopilotTurn => {
        if (d.base.speaker !== 'assistant') {
          return d.effectiveRunId ? { ...d.base, runId: d.effectiveRunId } : d.base;
        }
        const fromFrame = d.effectiveRunId ? hydrated.frames.get(d.effectiveRunId) : undefined;
        const fromSteps = d.effectiveRunId ? hydrated.steps.get(d.effectiveRunId) : undefined;
        const citations = d.citations ?? fromFrame?.citations ?? [];
        const steps = d.steps ?? fromSteps ?? [];
        const unsupportedClaims = d.unsupportedClaims ?? fromFrame?.unsupportedClaims;
        const proposedActionIds = d.proposedActionIds ?? fromFrame?.proposedActionIds;
        return {
          ...d.base,
          runId: d.effectiveRunId,
          citations,
          steps,
          ...(unsupportedClaims !== undefined ? { unsupportedClaims } : {}),
          ...(proposedActionIds !== undefined ? { proposedActionIds } : {}),
        };
      });
    },
    async accept(tenantId, turn) {
      const base = ConversationTurnSchema.parse(turn);
      if ((await insert(tenantId, base, null)).length > 0) return { created: true };
      const [row] = await db
        .select({ runId: agentCopilotTurns.runId })
        .from(agentCopilotTurns)
        .where(key(tenantId, base.conversationId, base.id))
        .limit(1);
      return { created: false, runId: row?.runId ?? null };
    },
    async attachRun(tenantId, conversationId, turnId, runId) {
      await db
        .update(agentCopilotTurns)
        .set({ runId })
        .where(key(tenantId, conversationId, turnId));
    },
    async release(tenantId, conversationId, turnId) {
      await db.delete(agentCopilotTurns).where(key(tenantId, conversationId, turnId));
    },
    async add(tenantId, turn, runId, meta) {
      const base = ConversationTurnSchema.parse(turn);
      const effectiveRunId =
        runId ??
        meta?.runId ??
        turn.runId ??
        (base.speaker === 'assistant' && base.speakerRef.kind === 'agent'
          ? base.speakerRef.id
          : null);
      let citations = meta?.citations ?? turn.citations;
      let steps = meta?.steps ?? turn.steps;
      let unsupportedClaims = meta?.unsupportedClaims ?? turn.unsupportedClaims;
      let proposedActionIds = meta?.proposedActionIds ?? turn.proposedActionIds;
      if (
        base.speaker === 'assistant' &&
        effectiveRunId &&
        (citations === undefined || steps === undefined)
      ) {
        const hydrated = await loadRunExtras([effectiveRunId]);
        const fromFrame = hydrated.frames.get(effectiveRunId);
        citations ??= fromFrame?.citations ?? [];
        unsupportedClaims ??= fromFrame?.unsupportedClaims;
        proposedActionIds ??= fromFrame?.proposedActionIds;
        steps ??= hydrated.steps.get(effectiveRunId) ?? [];
      }
      const stored = (
        base.speaker === 'assistant' ||
        effectiveRunId !== null ||
        citations !== undefined ||
        steps !== undefined
          ? {
              ...base,
              ...(effectiveRunId ? { runId: effectiveRunId } : {}),
              ...(citations !== undefined ? { citations: [...citations] } : {}),
              ...(steps !== undefined ? { steps: [...steps] } : {}),
              ...(unsupportedClaims !== undefined
                ? { unsupportedClaims: [...unsupportedClaims] }
                : {}),
              ...(proposedActionIds !== undefined
                ? { proposedActionIds: [...proposedActionIds] }
                : {}),
            }
          : base
      ) as ConversationTurn;
      await insert(tenantId, stored, effectiveRunId);
    },
  };
};
