import { createMockClient } from './mock/client';
import type {
  Actor, CaseCommand, CaseQuery, CaseWorkspace, CopilotCommand, CopilotStreamEvent, Decision, Feedback,
  LiveState, OperationsRow, Page, Problem, SourceRecord, WorkspaceEvent,
} from './types';

export interface StaffWorkspaceClient {
  me(): Promise<Actor>;
  listCases(q: CaseQuery): Promise<Page<OperationsRow>>;
  getWorkspace(caseId: string): Promise<CaseWorkspace>; // rejects Problem{status:404} if unknown
  getSource(sourceId: string): Promise<SourceRecord>;
  decide(cardId: string, decision: Decision, body: { values?: Record<string, string>; note?: string }, idempotencyKey: string): Promise<void>;
  command(caseId: string, cmd: CaseCommand, idempotencyKey: string): Promise<void>;
  askCopilot(caseId: string, input: { text: string } | { command: CopilotCommand }): AsyncIterable<CopilotStreamEvent>;
  sendFeedback(caseId: string, f: Feedback, idempotencyKey: string): Promise<void>;
  subscribe(on: (e: WorkspaceEvent) => void, onLive?: (s: LiveState) => void): () => void;
}

export const MOCK_MODE: boolean = import.meta.env?.VITE_STAFF_MOCK === '1';

let mock: StaffWorkspaceClient | undefined;
export function getClient(): StaffWorkspaceClient {
  if (!MOCK_MODE) throw new Error('Staff workspace API not wired yet');
  return (mock ??= createMockClient());
}

export function isProblem(e: unknown): e is Problem {
  return typeof e === 'object' && e !== null && typeof (e as Problem).status === 'number' && typeof (e as Problem).title === 'string';
}
