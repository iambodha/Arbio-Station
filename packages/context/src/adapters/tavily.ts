import type { SourceReference } from '@arbio-station/contracts';
import { z } from 'zod';
import { ContextRepositoryError } from '../errors.js';
import { boundedExcerpt, sha256Hex } from '../text-utils.js';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_RESULTS = 5;
const MAX_QUERY_CHARS = 300;
const MAX_URL_CHARS = 2048;

const configSchema = z.object({
  apiKey: z.string().trim().min(1).max(512)
}).strict();

const tavilyResponseSchema = z.object({
  results: z.array(z.object({
    title: z.string().max(500).optional(),
    url: z.string().max(MAX_URL_CHARS),
    content: z.string().max(20_000).optional(),
    published_date: z.string().max(80).optional()
  })).max(50).optional()
});

export type FetchLike = (input: string | URL, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect?: 'error' | 'follow' | 'manual';
  credentials?: 'omit' | 'same-origin' | 'include';
}) => Promise<Response>;

function assertPublicQuery(query: string): string {
  if (typeof query !== 'string') {
    throw new ContextRepositoryError('INVALID_INPUT', 'Public web query must be a string.');
  }
  const trimmed = query.trim().replace(/\s+/g, ' ');
  if (trimmed.length === 0 || trimmed.length > MAX_QUERY_CHARS || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new ContextRepositoryError('INVALID_INPUT', 'Public web query is empty, too long or contains control characters.');
  }
  const sensitivePatterns = [
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
    /\b(?:password|passphrase|passwd|pwd|api[- ]?key|access[- ]?token|secret)\b/i,
    /\b(?:booking|reservation|confirmation)\s+(?:id|code|number|reference)\b/i,
    /\b[A-Za-z0-9_-]{32,}\b/,
    /\b\d{9,}\b/,
    /https?:\/\//i
  ];
  if (sensitivePatterns.some(pattern => pattern.test(trimmed))) {
    throw new ContextRepositoryError('WEB_QUERY_PRIVATE', 'Public web query appears to contain private, credential or identifier material and was not sent.');
  }
  return trimmed;
}

function ipv4IsPrivateOrLocal(hostname: string): boolean {
  const parts = hostname.split('.').map(part => Number(part));
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127);
}

function safeResultUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username.length > 0 || url.password.length > 0) return undefined;
    if (url.href.length > MAX_URL_CHARS) return undefined;
    if (url.port !== '' && url.port !== '80' && url.port !== '443') return undefined;
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname === '::1') return undefined;
    if (hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('fe80') || ipv4IsPrivateOrLocal(hostname)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function cleanLabel(value: string | undefined, fallback: string): string {
  const cleaned = (value ?? fallback).replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return boundedExcerpt(cleaned.length > 0 ? cleaned : fallback, 160);
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily response exceeded the bounded size.');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value !== undefined) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily response exceeded the bounded size.');
      }
      chunks.push(value);
    }
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

/**
 * Optional Tavily search. The query argument is the only application-provided
 * content sent; callers must construct it from explicit public-world intent and
 * must not pass transcripts, booking identifiers, credentials or unit secrets.
 * No live validation has been performed by this package's tests.
 */
export async function searchPublicWebWithFetch(
  config: { apiKey: string },
  query: string,
  fetchImplementation: FetchLike
): Promise<SourceReference[]> {
  const parsedConfig = configSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_UNCONFIGURED', 'Tavily API key is missing or invalid.');
  }
  const publicQuery = assertPublicQuery(query);
  const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImplementation(TAVILY_SEARCH_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${parsedConfig.data.apiKey}`
      },
      body: JSON.stringify({
        query: publicQuery,
        max_results: MAX_RESULTS,
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
        include_images: false
      }),
      signal: timeoutSignal,
      redirect: 'error',
      credentials: 'omit'
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily search timed out.');
    }
    throw new ContextRepositoryError('WEB_ADAPTER_NETWORK_ERROR', 'Tavily search failed before a response was received.');
  }

  if (!response.ok) {
    throw new ContextRepositoryError('WEB_ADAPTER_HTTP_ERROR', 'Tavily search returned an HTTP error.', { status: response.status });
  }
  const rawText = await readLimitedText(response, MAX_RESPONSE_BYTES);
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily response was not valid JSON.');
  }
  const parsed = tavilyResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily response did not match the bounded result schema.');
  }

  const seenUrls = new Set<string>();
  const references: SourceReference[] = [];
  for (const item of parsed.data.results ?? []) {
    const safeUrl = safeResultUrl(item.url);
    if (safeUrl === undefined || seenUrls.has(safeUrl)) continue;
    const excerpt = boundedExcerpt((item.content ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' '), 500);
    if (excerpt.length === 0) continue;
    seenUrls.add(safeUrl);
    references.push({
      id: `tavily-${sha256Hex(safeUrl).slice(0, 20)}`,
      title: cleanLabel(item.title, safeUrl),
      unitId: 'public-web',
      version: 'tavily-search-v1',
      excerpt,
      kind: 'web',
      maySpeak: true,
      mayDisplay: true
    });
    if (references.length >= MAX_RESULTS) break;
  }
  return references;
}

export async function searchPublicWeb(config: { apiKey: string }, query: string): Promise<SourceReference[]> {
  return searchPublicWebWithFetch(config, query, fetch);
}
