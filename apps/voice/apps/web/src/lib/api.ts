import type {
  ConversationMode,
  DocumentDisclosure,
  ExecutionTraceStep,
  Guidance,
  KnowledgeDocument,
  Language,
  ProviderHealth,
  SessionCreated,
  SessionSnapshot,
  SubTicketStatus
} from '@arbio-station/voice-contracts';
import {
  parseActionApproveResponse,
  parseActionRejectResponse,
  parseCaseDraftResponse,
  parseCaseDraftUpdateResponse,
  parseCasePhotoResponse,
  parseCaseSubmitResponse,
  parseDocumentList,
  parseGuidanceList,
  parseKbDraftResponse,
  parseKnowledgeDocument,
  parseProactiveScanResponse,
  parseProactiveTriggerResponse,
  parseProviderHealthList,
  parseReplayResponse,
  parseSessionCreated,
  parseSessionSnapshot,
  parseSituationListResponse,
  parseSubTicketStatusResponse,
  parseTicketListResponse,
  parseTicketResolveResponse,
  parseTraceListResponse,
  parseUnitListResponse,
  type ActionApproveResponse,
  type ActionRejectResponse,
  type CaseDraftResponse,
  type CaseDraftUpdateResponse,
  type CaseFact,
  type CasePhotoResponse,
  type CaseSubmitResponse,
  type KbDraftResponse,
  type ProactiveScanResponse,
  type ProactiveTriggerResponse,
  type ReplayResponse,
  type SituationListResponse,
  type SubTicketStatusResponse,
  type TicketListResponse,
  type TicketResolveResponse,
  type UnitListResponse
} from './protocol';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code = 'api-error'
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiRequestOptions {
  method?: 'GET' | 'POST';
  token?: string;
  sessionId?: string;
  json?: unknown;
  formData?: FormData;
}

async function apiRequest<T>(path: string, options: ApiRequestOptions, parse: (value: unknown) => T): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
  if (options.sessionId) headers.set('X-Session-Id', options.sessionId);
  if (options.json !== undefined) headers.set('Content-Type', 'application/json');

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.formData ?? (options.json !== undefined ? JSON.stringify(options.json) : undefined),
      credentials: 'same-origin'
    });
  } catch {
    throw new ApiError('The local Arbio Station API is unreachable.', 0, 'api-unreachable');
  }

  let payload: unknown = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError('The local Arbio Station API returned malformed JSON.', response.status, 'api-malformed-json');
    }
  }

  if (!response.ok) {
    const serverError = typeof payload === 'object' && payload !== null && 'message' in payload && typeof payload.message === 'string'
      ? payload.message
      : 'The local Arbio Station API request failed.';
    const code = typeof payload === 'object' && payload !== null && 'code' in payload && typeof payload.code === 'string'
      ? payload.code
      : typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : 'api-error';
    throw new ApiError(serverError, response.status, code);
  }

  try {
    return parse(payload);
  } catch {
    throw new ApiError('The local Arbio Station API returned an unexpected response shape.', response.status, 'api-contract-mismatch');
  }
}

function identityObject(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) throw new Error('expected object');
  return value;
}

export function fetchHealth(): Promise<{ ok: true; providers: ProviderHealth[] }> {
  return apiRequest('/api/health', {}, parseProviderHealthList);
}

export function fetchUnits(): Promise<UnitListResponse> {
  return apiRequest('/api/units', {}, parseUnitListResponse);
}

export function createSession(input: {
  language: Language;
  humanLanguage: Language;
  transport: 'local' | 'vonage';
  unitId?: string;
  reservationId?: string;
}): Promise<SessionCreated> {
  return apiRequest('/api/sessions', { method: 'POST', json: input }, parseSessionCreated);
}

export function fetchSession(sessionId: string, token: string): Promise<SessionSnapshot> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}`, { token }, parseSessionSnapshot);
}

export function setSessionMode(sessionId: string, token: string, mode: ConversationMode): Promise<SessionSnapshot> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/mode`, { method: 'POST', token, json: { mode } }, parseSessionSnapshot);
}

export function endSessionHttp(sessionId: string, token: string): Promise<SessionSnapshot> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/end`, { method: 'POST', token }, parseSessionSnapshot);
}

export function fetchGuidance(sessionId: string, token: string): Promise<{ guidance: Guidance[] }> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/guidance`, { token }, parseGuidanceList);
}

export function fetchSessionTrace(sessionId: string, token: string): Promise<{ steps: ExecutionTraceStep[] }> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/trace`, { token }, parseTraceListResponse);
}

export function fetchDocuments(sessionId: string, token: string): Promise<{ documents: KnowledgeDocument[] }> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/documents`, { token }, parseDocumentList);
}

export function uploadDocument(sessionId: string, token: string, title: string, file: File): Promise<KnowledgeDocument> {
  const formData = new FormData();
  formData.set('title', title);
  formData.set('file', file, file.name);
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/documents`, { method: 'POST', token, formData }, parseKnowledgeDocument);
}

export function approveDocument(sessionId: string, token: string, documentId: string, disclosure?: DocumentDisclosure): Promise<KnowledgeDocument> {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(sessionId)}/documents/${encodeURIComponent(documentId)}/approve`,
    { method: 'POST', token, json: disclosure ? { disclosure } : {} },
    parseKnowledgeDocument
  );
}

export async function downloadTranscriptExport(sessionId: string, token: string): Promise<{ filename: string; blob: Blob }> {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  let response: Response;
  try {
    response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/export`, { headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError('The local Arbio Station API is unreachable.', 0, 'api-unreachable');
  }
  if (!response.ok) throw new ApiError('Transcript export failed.', response.status, 'export-failed');
  const json: unknown = await response.json();
  identityObject(json);
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
  return { filename: `arbio-station-${sessionId}.json`, blob };
}

export function fetchCaseDraft(sessionId: string, token: string): Promise<CaseDraftResponse> {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/case-draft`, { token }, parseCaseDraftResponse);
}

export function updateCaseDraft(
  sessionId: string,
  token: string,
  patch: { summary?: string; facts?: CaseFact[]; attemptedSteps?: string[]; replaceFacts?: boolean }
): Promise<CaseDraftUpdateResponse> {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(sessionId)}/case-draft`,
    { method: 'POST', token, json: patch },
    parseCaseDraftUpdateResponse
  );
}

export function uploadCasePhoto(sessionId: string, token: string, file: File, caption: string): Promise<CasePhotoResponse> {
  const formData = new FormData();
  formData.set('file', file, file.name);
  formData.set('caption', caption);
  return apiRequest(
    `/api/sessions/${encodeURIComponent(sessionId)}/case-photo`,
    { method: 'POST', token, formData },
    parseCasePhotoResponse
  );
}

export function submitCaseDraft(
  sessionId: string,
  token: string,
  input: {
    summary?: string;
    facts?: CaseFact[];
    attemptedSteps?: string[];
    replaceFacts?: boolean;
    situationId?: string;
    estimatedCostEur?: number;
  } = {}
): Promise<CaseSubmitResponse> {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(sessionId)}/case-submit`,
    { method: 'POST', token, json: input },
    parseCaseSubmitResponse
  );
}

export function fetchTickets(sessionId: string, token: string): Promise<TicketListResponse> {
  return apiRequest('/api/tickets', { token, sessionId }, parseTicketListResponse);
}

export function approveTicketAction(
  sessionId: string,
  token: string,
  ticketId: string,
  actionId: string,
  input: { editedDraft?: string; subTicketId?: string } = {}
): Promise<ActionApproveResponse> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/actions/${encodeURIComponent(actionId)}/approve`,
    { method: 'POST', token, sessionId, json: input },
    parseActionApproveResponse
  );
}

export function rejectTicketAction(
  sessionId: string,
  token: string,
  ticketId: string,
  actionId: string,
  input: { reason?: string; subTicketId?: string } = {}
): Promise<ActionRejectResponse> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/actions/${encodeURIComponent(actionId)}/reject`,
    { method: 'POST', token, sessionId, json: input },
    parseActionRejectResponse
  );
}

export function updateSubTicketStatus(
  sessionId: string,
  token: string,
  ticketId: string,
  subTicketId: string,
  input: { status?: SubTicketStatus; owner?: string; note?: string; forceUnblock?: boolean }
): Promise<SubTicketStatusResponse> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/subtickets/${encodeURIComponent(subTicketId)}/status`,
    { method: 'POST', token, sessionId, json: input },
    parseSubTicketStatusResponse
  );
}

export function resolveTicket(
  sessionId: string,
  token: string,
  ticketId: string,
  input: { resolutionSummary: string; guestMessage?: string; autoDraftKb?: boolean }
): Promise<TicketResolveResponse> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/resolve`,
    { method: 'POST', token, sessionId, json: input },
    parseTicketResolveResponse
  );
}

export function replayTicketEvent(
  sessionId: string,
  token: string,
  ticketId: string,
  input: { situationId?: string; eventText?: string } = {}
): Promise<ReplayResponse> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/replay`,
    { method: 'POST', token, sessionId, json: input },
    parseReplayResponse
  );
}

export function scanProactiveSignals(sessionId: string, token: string): Promise<ProactiveScanResponse> {
  return apiRequest('/api/proactive/scan', { method: 'POST', token, sessionId, json: {} }, parseProactiveScanResponse);
}

export function triggerProactiveTicket(
  sessionId: string,
  token: string,
  input: { signalId?: string; situationId?: string }
): Promise<ProactiveTriggerResponse> {
  return apiRequest('/api/proactive/trigger', { method: 'POST', token, sessionId, json: input }, parseProactiveTriggerResponse);
}

export function fetchSituations(sessionId: string, token: string): Promise<SituationListResponse> {
  return apiRequest('/api/situations', { token, sessionId }, parseSituationListResponse);
}

export function approveKbDraft(sessionId: string, token: string, draftId: string): Promise<KbDraftResponse> {
  return apiRequest(
    `/api/kb-drafts/${encodeURIComponent(draftId)}/approve`,
    { method: 'POST', token, sessionId, json: {} },
    parseKbDraftResponse
  );
}

export function rejectKbDraft(sessionId: string, token: string, draftId: string, reason?: string): Promise<KbDraftResponse> {
  return apiRequest(
    `/api/kb-drafts/${encodeURIComponent(draftId)}/reject`,
    { method: 'POST', token, sessionId, json: reason ? { reason } : {} },
    parseKbDraftResponse
  );
}
