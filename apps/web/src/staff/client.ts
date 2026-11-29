import { API_URL } from '../clients/api/config';
import { createApiClient } from './api/client';
import { createMockClient } from './mock/client';
import type {
  Actor, CaseCommand, CaseCommandBody, CaseQuery, CaseWorkspace, CopilotCommand, CopilotStreamEvent, Decision, Feedback,
  LiveState, OperationsRow, Page, Problem, SourceRecord, WorkspaceEvent,
} from './types';

export interface StaffWorkspaceClient {
  me(): Promise<Actor>;
  listCases(q: CaseQuery): Promise<Page<OperationsRow>>;
  getWorkspace(caseId: string): Promise<CaseWorkspace>; // rejects Problem{status:404} if unknown
  getSource(sourceId: string): Promise<SourceRecord>;
  decide(cardId: string, decision: Decision, body: { values?: Record<string, string>; input?: Record<string, unknown>; note?: string }, idempotencyKey: string): Promise<void>;
  command(caseId: string, cmd: CaseCommand, idempotencyKey: string, body?: CaseCommandBody): Promise<void>;
  addNote?(caseId: string, text: string, idempotencyKey: string): Promise<void>;
  sendGuestReply?(caseId: string, body: { text: string; channel?: 'sms' | 'whatsapp' | 'email' | 'ota_message'; rationale?: string }, idempotencyKey: string): Promise<void>;
  takeOverApproval?(approvalId: string, idempotencyKey: string): Promise<void>;
  dispose?(): void;
  askCopilot(caseId: string, input: { text: string } | { command: CopilotCommand }, options?: { idempotencyKey?: string; clientMessageId?: string; signal?: AbortSignal }): AsyncIterable<CopilotStreamEvent>;
  sendFeedback(caseId: string, f: Feedback, idempotencyKey: string): Promise<void>;
  subscribeCase?(caseId: string, on: (e: WorkspaceEvent) => void, onLive?: (s: LiveState) => void, onProblem?: (p: Problem) => void): () => void;
  subscribe(on: (e: WorkspaceEvent) => void, onLive?: (s: LiveState) => void, onProblem?: (p: Problem) => void): () => void;
}

export const MOCK_MODE: boolean = import.meta.env?.VITE_STAFF_MOCK === '1';

let mock: StaffWorkspaceClient | undefined;
let api: StaffWorkspaceClient | undefined;
export function resetClient() { api?.dispose?.(); api = undefined; }
export function getClient(): StaffWorkspaceClient {
  if (!MOCK_MODE) return (api ??= createApiClient({ baseUrl: API_URL, onSessionInvalidated: () => { resetClient(); window.dispatchEvent(new Event('staff-session-invalidated')); } }));
  return (mock ??= createMockClient());
}

export function isProblem(e: unknown): e is Problem {
  return typeof e === 'object' && e !== null && typeof (e as Problem).status === 'number' && typeof (e as Problem).title === 'string';
}
