import type {
  ConversationMode,
  DocumentDisclosure,
  Guidance,
  KnowledgeDocument,
  Language,
  ProviderHealth,
  SessionCreated,
  SessionSnapshot
} from '@arbio-station/voice-contracts';
import {
  parseDocumentList,
  parseGuidanceList,
  parseKnowledgeDocument,
  parseProviderHealthList,
  parseSessionCreated,
  parseSessionSnapshot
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
  json?: unknown;
  formData?: FormData;
}

async function apiRequest<T>(path: string, options: ApiRequestOptions, parse: (value: unknown) => T): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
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
