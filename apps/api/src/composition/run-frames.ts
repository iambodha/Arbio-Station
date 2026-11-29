import type { AgentRun, AgentStreamEvent } from '@arbio-station/contracts';
import { createInMemoryRunStore, type RunStore } from '../agent/index.js';

export interface LoggedFrame {
  readonly runId: string;
  readonly frame: AgentStreamEvent;
}

/**
 * The agent RunStore plus one append-ordered log of every run's frames, so a stream can span
 * several runs (the case copilot: one run per message). `runOf` knows each run from its
 * `run.started` frame without a store round-trip.
 * TODO(W1): back this with the Postgres run store (agent_runs / agent_run_frames); in-memory
 * until then, so runs and copilot history do not survive a restart.
 */
export interface RunFrameLog {
  readonly store: RunStore;
  runOf(runId: string): AgentRun | undefined;
  /** Frames of runs matching `filter`, after `cursor` (from the start when it is unknown). */
  replay(filter: (run: AgentRun) => boolean, cursor: string | undefined): AgentStreamEvent[];
  subscribe(listener: (entry: LoggedFrame) => void): () => void;
}

export const createRunFrameLog = (inner: RunStore = createInMemoryRunStore()): RunFrameLog => {
  const log: LoggedFrame[] = [];
  const runs = new Map<string, AgentRun>();
  const listeners = new Set<(entry: LoggedFrame) => void>();
  const store: RunStore = {
    ...inner,
    async appendFrame(runId, frame) {
      if (frame.type === 'run.started') runs.set(runId, frame.data.run);
      const entry = { runId, frame };
      log.push(entry);
      // Global listeners first: a stream filtering by run must know the run before its frames.
      for (const l of listeners) {
        try {
          l(entry);
        } catch {
          // A broken listener must not fail the run.
        }
      }
      await inner.appendFrame(runId, frame);
    },
  };
  return {
    store,
    runOf: (runId) => runs.get(runId),
    replay(filter, cursor) {
      const mine = log.filter((e) => {
        const run = runs.get(e.runId);
        return run !== undefined && filter(run);
      });
      const at = cursor ? mine.findIndex((e) => e.frame.id === cursor) : -1;
      return mine.slice(at + 1).map((e) => e.frame);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
