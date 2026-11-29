/**
 * Recent execution trace steps per session, for staff watching a live session
 * (`GET /api/sessions/:id/trace`, operator/human only). In memory and bounded; every step is
 * passed through the storage code guard before it is kept or sent.
 */
import type { ExecutionTraceStep } from '@arbio-station/voice-protocol';

const MAX_STEPS_PER_SESSION = 250;
const MAX_SESSIONS = 500;

export class TraceLog {
  private readonly sessions = new Map<string, ExecutionTraceStep[]>();

  constructor(private readonly redact: (sessionId: string, step: ExecutionTraceStep) => ExecutionTraceStep) {}

  /** Guards and records a step; returns the guarded step (what may be shown to staff). */
  record(sessionId: string, step: ExecutionTraceStep): ExecutionTraceStep {
    const safe = this.redact(sessionId, step);
    let steps = this.sessions.get(sessionId);
    if (!steps) {
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      steps = [];
      this.sessions.set(sessionId, steps);
    }
    const index = steps.findIndex(existing => existing.id === safe.id);
    if (index >= 0) steps[index] = safe;
    else steps.push(safe);
    while (steps.length > MAX_STEPS_PER_SESSION) steps.shift();
    return safe;
  }

  list(sessionId: string): ExecutionTraceStep[] {
    return [...(this.sessions.get(sessionId) ?? [])];
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
