import { type CaseEvent, type LearningEvent, POLICY_STREAM_ID } from '@arbio-station/tickets';

/** Minimal valid events for store tests (no personal data). */

export const CASE_A = 'cas-00000000000a';
export const CASE_B = 'cas-00000000000b';

export const noteEvent = (caseId: string, seq: number, text = `note ${seq}`): CaseEvent => ({
  eventId: `${caseId}:${seq}`,
  caseId,
  seq,
  type: 'InternalNoteAdded',
  payload: { noteId: `not-${seq}`, text },
  source: 'staff',
  actorId: 'lena.hartmann',
  sessionId: 'ses-1',
  mfaVerified: true,
  approvedBy: null,
  occurredAt: new Date(Date.UTC(2026, 10, 28, 10, seq)).toISOString(),
  timerKey: null,
});

export const notes = (caseId: string, from: number, n: number): CaseEvent[] =>
  Array.from({ length: n }, (_, i) => noteEvent(caseId, from + i));

export const learningEvent = (seq: number): LearningEvent => ({
  eventId: `${POLICY_STREAM_ID}:${seq}`,
  streamId: POLICY_STREAM_ID,
  seq,
  type: 'LearningPolicyEvaluated',
  payload: {
    command: 'PromoteActionType',
    allowed: false,
    rule: 'lead_only',
    reason: 'not a lead',
  },
  source: 'staff',
  actorId: 'sophie.wendt',
  sessionId: 'ses-2',
  mfaVerified: true,
  approvedBy: null,
  occurredAt: new Date(Date.UTC(2026, 10, 28, 11, seq)).toISOString(),
  timerKey: null,
});
