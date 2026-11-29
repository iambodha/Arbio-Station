import type { AgentRun, AgentStreamEvent } from '@arbio-station/contracts';
import type { DurableRunStore, RunFrameFilter, RunStore } from '../agent/index.js';

export interface LoggedFrame {
  readonly run: AgentRun;
  readonly frame: AgentStreamEvent;
}

/**
 * The agent RunStore (durable: Postgres agent_runs / agent_run_frames) plus in-process fan-out
 * of every run's frames, so a stream can span several runs (the case copilot: one run per
 * message). Replay reads Postgres, so an accepted run and its frames survive a restart; live
 * delivery is this process's frames only (multi-process fan-out is TODO with the case hub).
 */
export interface RunFrameLog {
  readonly store: RunStore;
  /** Durable frames of the runs matching `filter` after `cursor` (from the start when unknown). */
  replay(filter: RunFrameFilter, cursor: string | undefined): Promise<AgentStreamEvent[]>;
  subscribe(listener: (entry: LoggedFrame) => void): () => void;
  /**
   * Ends runs lost with a previous process (DurableRunStore.interruptOrphans), one run or all,
   * and tells live streams. Returns how many runs it ended.
   */
  recover(runId?: string): Promise<number>;
}

export interface RunFrameLogOptions {
  readonly now: () => Date;
  /** Grace after a run's wall-clock budget before it counts as orphaned. */
  readonly graceMs: number;
  /** Runs before a frame is acknowledged (e.g. persisting the copilot answer as a turn). */
  readonly onFrame?: (run: AgentRun, frame: AgentStreamEvent) => Promise<void>;
}

export const createRunFrameLog = (
  inner: DurableRunStore,
  options: RunFrameLogOptions,
): RunFrameLog => {
  /** Runs executing in this process, known from their run.started frame. */
  const active = new Map<string, AgentRun>();
  const listeners = new Set<(entry: LoggedFrame) => void>();
  const dispatch = (entry: LoggedFrame) => {
    for (const l of listeners) {
      try {
        l(entry);
      } catch {
        // A broken listener must not fail the run.
      }
    }
  };
  const store: RunStore = {
    ...inner,
    async appendFrame(runId, frame) {
      if (frame.type === 'run.started') active.set(runId, frame.data.run);
      await inner.appendFrame(runId, frame);
      const run = active.get(runId);
      if (!run) return;
      await options.onFrame?.(run, frame);
      dispatch({ run, frame });
      if (frame.type === 'run.completed' || frame.type === 'run.failed') active.delete(runId);
    },
  };
  return {
    store,
    replay: (filter, cursor) => inner.replay(filter, cursor),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async recover(runId) {
      const ended = await inner.interruptOrphans({
        now: options.now(),
        graceMs: options.graceMs,
        ...(runId ? { runId } : {}),
      });
      for (const entry of ended) {
        active.delete(entry.run.id);
        dispatch(entry);
      }
      return ended.length;
    },
  };
};
