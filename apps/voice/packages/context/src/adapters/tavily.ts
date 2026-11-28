import { tavily, TavilyRequestError } from '@tavily/core';
import type { SourceReference } from '@arbio-station/voice-contracts';
import { z } from 'zod';
import { ContextRepositoryError } from '../errors.js';
import { boundedExcerpt, sha256Hex } from '../text-utils.js';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const TAVILY_EXTRACT_URL = 'https://api.tavily.com/extract';
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_MAX_RESULTS = 5;
const MAX_QUERY_CHARS = 360;
const MAX_URL_CHARS = 2048;
const CACHE_TTL_MS = 10 * 60 * 1_000;
const MAX_CACHE_ENTRIES = 128;

const configSchema = z.object({
  apiKey: z.string().trim().min(1).max(512)
}).strict();

const tavilyResponseSchema = z.object({
  answer: z.string().max(4_000).nullable().optional(),
  results: z.array(z.object({
    title: z.string().max(500).nullable().optional(),
    url: z.string().max(MAX_URL_CHARS),
    content: z.string().max(20_000).nullable().optional(),
    published_date: z.string().max(80).nullable().optional(),
    publishedDate: z.string().max(80).nullable().optional()
  })).max(50).optional()
});

const tavilyExtractResponseSchema = z.object({
  results: z.array(z.object({
    url: z.string().max(MAX_URL_CHARS),
    title: z.string().max(500).nullable().optional(),
    raw_content: z.string().max(50_000).optional(),
    rawContent: z.string().max(50_000).optional()
  })).max(10).optional()
});

export type FetchLike = (input: string | URL, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect?: 'error' | 'follow' | 'manual';
  credentials?: 'omit' | 'same-origin' | 'include';
}) => Promise<Response>;

export interface PublicWebSearchOptions {
  searchDepth?: 'ultra-fast' | 'fast' | 'basic' | 'advanced';
  topic?: 'general' | 'news';
  timeRange?: 'day' | 'week' | 'month' | 'year';
  country?: string;
  chunksPerSource?: number;
  maxResults?: number;
  timeoutMs?: number;
  useCache?: boolean;
}

export interface PublicPageExtractOptions {
  focusQuery?: string;
  chunksPerSource?: number;
  timeoutMs?: number;
  useCache?: boolean;
}

interface CacheEntry {
  expiresAt: number;
  references: SourceReference[];
}

const responseCache = new Map<string, CacheEntry>();

export function clearTavilyCache(): void {
  responseCache.clear();
}

function getCached(cacheKey: string): SourceReference[] | undefined {
  const entry = responseCache.get(cacheKey);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(cacheKey);
    return undefined;
  }
  return entry.references.map(ref => ({ ...ref }));
}

function setCached(cacheKey: string, references: SourceReference[]): void {
  if (responseCache.has(cacheKey)) {
    responseCache.delete(cacheKey);
  }
  responseCache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    references: references.map(ref => ({ ...ref }))
  });
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
}

export function assertPublicQuery(query: string): string {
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
    /\b(?:rsv|unt|slc|sml)-[a-f0-9]{8,}\b/i,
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

export function safePublicHttpUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username.length > 0 || url.password.length > 0) return undefined;
    if (url.href.length > MAX_URL_CHARS) return undefined;
    if (url.port !== '' && url.port !== '80' && url.port !== '443') return undefined;
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      hostname === 'localhost'
      || hostname.endsWith('.localhost')
      || hostname.endsWith('.local')
      || hostname.endsWith('.internal')
      || hostname === 'metadata'
      || hostname === '::1'
      || hostname === '0:0:0:0:0:0:0:1'
    ) {
      return undefined;
    }
    if (
      hostname.startsWith('fc')
      || hostname.startsWith('fd')
      || hostname.startsWith('fe80')
      || hostname.startsWith('::ffff:127.')
      || hostname.startsWith('::ffff:10.')
      || hostname.startsWith('::ffff:169.254.')
      || hostname.startsWith('::ffff:192.168.')
      || ipv4IsPrivateOrLocal(hostname)
    ) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function cleanLabel(value: string | null | undefined, fallback: string): string {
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

function mapSearchResultsToReferences(
  rawResults: Array<{
    title?: string | null;
    url: string;
    content?: string | null;
    published_date?: string | null;
    publishedDate?: string | null;
  }>,
  maxResults: number,
  version: string
): SourceReference[] {
  const seenUrls = new Set<string>();
  const references: SourceReference[] = [];
  for (const item of rawResults) {
    const safeUrl = safePublicHttpUrl(item.url);
    if (safeUrl === undefined || seenUrls.has(safeUrl)) continue;
    const excerpt = boundedExcerpt((item.content ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' '), 500);
    if (excerpt.length === 0) continue;
    seenUrls.add(safeUrl);
    const pubDate = (item.publishedDate ?? item.published_date ?? undefined)?.trim();
    references.push({
      id: `tavily-${sha256Hex(safeUrl).slice(0, 20)}`,
      title: cleanLabel(item.title, safeUrl),
      unitId: 'public-web',
      version,
      excerpt,
      kind: 'web',
      maySpeak: true,
      mayDisplay: true,
      url: safeUrl,
      ...(pubDate ? { publishedAt: pubDate.slice(0, 80) } : {})
    });
    if (references.length >= maxResults) break;
  }
  return references;
}

/**
 * Optional Tavily search with injectable fetch (used by deterministic adapter tests and custom transports).
 * The query argument is validated to exclude PII, booking identifiers, credentials, or embedded URLs.
 */
export async function searchPublicWebWithFetch(
  config: { apiKey: string },
  query: string,
  fetchImplementation: FetchLike,
  options?: PublicWebSearchOptions
): Promise<SourceReference[]> {
  const parsedConfig = configSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_UNCONFIGURED', 'Tavily API key is missing or invalid.');
  }
  const publicQuery = assertPublicQuery(query);
  const searchDepth = options?.searchDepth ?? 'basic';
  const maxResults = Math.min(10, Math.max(1, options?.maxResults ?? DEFAULT_MAX_RESULTS));
  const timeoutMs = Math.min(15_000, Math.max(500, options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS));
  const cacheKey = `search|${searchDepth}|${options?.topic ?? ''}|${options?.timeRange ?? ''}|${options?.country ?? ''}|${maxResults}|${publicQuery.toLowerCase()}`;

  if (options?.useCache) {
    const hit = getCached(cacheKey);
    if (hit !== undefined) return hit;
  }

  const requestBody: Record<string, unknown> = {
    query: publicQuery,
    max_results: maxResults,
    search_depth: searchDepth,
    include_answer: false,
    include_raw_content: false,
    include_images: false
  };
  const supportsCountryParam = searchDepth === 'basic' || searchDepth === 'advanced';
  if (options?.topic) requestBody['topic'] = options.topic;
  if (options?.timeRange) requestBody['time_range'] = options.timeRange;
  if (options?.country && supportsCountryParam) requestBody['country'] = options.country;
  if (options?.chunksPerSource && (searchDepth === 'fast' || searchDepth === 'advanced')) {
    requestBody['chunks_per_source'] = Math.min(5, Math.max(1, options.chunksPerSource));
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetchImplementation(TAVILY_SEARCH_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${parsedConfig.data.apiKey}`
      },
      body: JSON.stringify(requestBody),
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

  const version = searchDepth === 'fast' || searchDepth === 'ultra-fast' ? 'tavily-fast-v1' : 'tavily-search-v1';
  const references = mapSearchResultsToReferences(parsed.data.results ?? [], maxResults, version);
  if (options?.useCache && references.length > 0) {
    setCached(cacheKey, references);
  }
  return references;
}

/**
 * Production Tavily search powered by the official `@tavily/core` SDK, with strict PII query scrubbing,
 * SSRF-safe URL filtering, bounded timeouts, and optional short-TTL caching for low-latency voice turns.
 */
export async function searchPublicWeb(
  config: { apiKey: string },
  query: string,
  options?: PublicWebSearchOptions
): Promise<SourceReference[]> {
  const parsedConfig = configSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_UNCONFIGURED', 'Tavily API key is missing or invalid.');
  }
  const publicQuery = assertPublicQuery(query);
  const searchDepth = options?.searchDepth ?? 'fast';
  const maxResults = Math.min(10, Math.max(1, options?.maxResults ?? DEFAULT_MAX_RESULTS));
  const timeoutMs = Math.min(15_000, Math.max(500, options?.timeoutMs ?? 3_200));
  const cacheKey = `sdk-search|${searchDepth}|${options?.topic ?? ''}|${options?.timeRange ?? ''}|${options?.country ?? ''}|${maxResults}|${publicQuery.toLowerCase()}`;

  if (options?.useCache !== false) {
    const hit = getCached(cacheKey);
    if (hit !== undefined) return hit;
  }

  const client = tavily({ apiKey: parsedConfig.data.apiKey });
  let timer: NodeJS.Timeout | undefined;
  try {
    const supportsCountryParam = searchDepth === 'basic' || searchDepth === 'advanced';
    const sdkPromise = client.search(publicQuery, {
      searchDepth,
      maxResults,
      includeAnswer: false,
      includeRawContent: false,
      includeImages: false,
      timeout: Math.max(1, Math.ceil(timeoutMs / 1_000)),
      ...(options?.topic ? { topic: options.topic } : {}),
      ...(options?.timeRange ? { timeRange: options.timeRange } : {}),
      ...(options?.country && supportsCountryParam ? { country: options.country } : {}),
      ...(options?.chunksPerSource && (searchDepth === 'fast' || searchDepth === 'advanced')
        ? { chunksPerSource: Math.min(5, Math.max(1, options.chunksPerSource)) }
        : {})
    });

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily search timed out.'));
      }, timeoutMs);
      timer.unref?.();
    });

    const rawResponse = await Promise.race([sdkPromise, timeoutPromise]);
    const parsed = tavilyResponseSchema.safeParse(rawResponse);
    if (!parsed.success) {
      throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily SDK response did not match the bounded result schema.');
    }

    const version = searchDepth === 'fast' || searchDepth === 'ultra-fast' ? 'tavily-fast-v1' : 'tavily-search-v1';
    const references = mapSearchResultsToReferences(parsed.data.results ?? [], maxResults, version);
    if (options?.useCache !== false && references.length > 0) {
      setCached(cacheKey, references);
    }
    return references;
  } catch (error) {
    if (error instanceof ContextRepositoryError) throw error;
    if (error instanceof TavilyRequestError) {
      throw new ContextRepositoryError('WEB_ADAPTER_HTTP_ERROR', 'Tavily search returned an HTTP error.', { status: error.status });
    }
    if (error instanceof Error && (/timeout|timed out|abort/i.test(error.message) || error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily search timed out.');
    }
    throw new ContextRepositoryError('WEB_ADAPTER_NETWORK_ERROR', 'Tavily search failed before a response was received.');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function extractPublicPageWithFetch(
  config: { apiKey: string },
  rawUrl: string,
  fetchImplementation: FetchLike,
  options?: PublicPageExtractOptions
): Promise<SourceReference[]> {
  const parsedConfig = configSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_UNCONFIGURED', 'Tavily API key is missing or invalid.');
  }
  const targetUrl = safePublicHttpUrl(rawUrl);
  if (!targetUrl) {
    throw new ContextRepositoryError('INVALID_INPUT', 'Target URL must be a safe public http(s) URL.');
  }
  const focusQuery = options?.focusQuery ? assertPublicQuery(options.focusQuery) : undefined;
  const timeoutMs = Math.min(15_000, Math.max(500, options?.timeoutMs ?? 3_400));
  const cacheKey = `extract|${targetUrl}|${focusQuery?.toLowerCase() ?? ''}`;
  if (options?.useCache) {
    const hit = getCached(cacheKey);
    if (hit !== undefined) return hit;
  }

  const requestBody: Record<string, unknown> = {
    urls: [targetUrl],
    extract_depth: 'basic',
    format: 'text',
    include_images: false
  };
  if (focusQuery) {
    requestBody['query'] = focusQuery;
    requestBody['chunks_per_source'] = Math.min(5, Math.max(1, options?.chunksPerSource ?? 3));
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetchImplementation(TAVILY_EXTRACT_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${parsedConfig.data.apiKey}`
      },
      body: JSON.stringify(requestBody),
      signal: timeoutSignal,
      redirect: 'error',
      credentials: 'omit'
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily extract timed out.');
    }
    throw new ContextRepositoryError('WEB_ADAPTER_NETWORK_ERROR', 'Tavily extract failed before a response was received.');
  }

  if (!response.ok) {
    throw new ContextRepositoryError('WEB_ADAPTER_HTTP_ERROR', 'Tavily extract returned an HTTP error.', { status: response.status });
  }
  const rawText = await readLimitedText(response, MAX_RESPONSE_BYTES);
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily extract response was not valid JSON.');
  }
  const parsed = tavilyExtractResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily extract response did not match the bounded schema.');
  }

  const references: SourceReference[] = [];
  for (const item of parsed.data.results ?? []) {
    const safeUrl = safePublicHttpUrl(item.url);
    if (!safeUrl) continue;
    const content = (item.rawContent ?? item.raw_content ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const excerpt = boundedExcerpt(content, 580);
    if (!excerpt) continue;
    references.push({
      id: `tavily-ext-${sha256Hex(`${safeUrl}|${focusQuery ?? ''}`).slice(0, 16)}`,
      title: cleanLabel(item.title, safeUrl),
      unitId: 'public-web',
      version: 'tavily-extract-v1',
      excerpt,
      kind: 'web',
      maySpeak: true,
      mayDisplay: true,
      url: safeUrl
    });
  }
  if (options?.useCache && references.length > 0) {
    setCached(cacheKey, references);
  }
  return references;
}

/**
 * Production URL inspection powered by `@tavily/core` `extract()`, allowing the voice concierge
 * to inspect menus, opening hours, or event details on a surfaced public URL safely.
 */
export async function extractPublicPage(
  config: { apiKey: string },
  rawUrl: string,
  options?: PublicPageExtractOptions
): Promise<SourceReference[]> {
  const parsedConfig = configSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ContextRepositoryError('WEB_ADAPTER_UNCONFIGURED', 'Tavily API key is missing or invalid.');
  }
  const targetUrl = safePublicHttpUrl(rawUrl);
  if (!targetUrl) {
    throw new ContextRepositoryError('INVALID_INPUT', 'Target URL must be a safe public http(s) URL.');
  }
  const focusQuery = options?.focusQuery ? assertPublicQuery(options.focusQuery) : undefined;
  const timeoutMs = Math.min(15_000, Math.max(500, options?.timeoutMs ?? 3_400));
  const cacheKey = `sdk-extract|${targetUrl}|${focusQuery?.toLowerCase() ?? ''}`;

  if (options?.useCache !== false) {
    const hit = getCached(cacheKey);
    if (hit !== undefined) return hit;
  }

  const client = tavily({ apiKey: parsedConfig.data.apiKey });
  let timer: NodeJS.Timeout | undefined;
  try {
    const sdkPromise = client.extract([targetUrl], {
      extractDepth: 'basic',
      format: 'text',
      includeImages: false,
      timeout: Math.max(1, Math.ceil(timeoutMs / 1_000)),
      ...(focusQuery
        ? {
            query: focusQuery,
            chunksPerSource: Math.min(5, Math.max(1, options?.chunksPerSource ?? 3))
          }
        : {})
    });

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily extract timed out.'));
      }, timeoutMs);
      timer.unref?.();
    });

    const rawResponse = await Promise.race([sdkPromise, timeoutPromise]);
    const parsed = tavilyExtractResponseSchema.safeParse(rawResponse);
    if (!parsed.success) {
      throw new ContextRepositoryError('WEB_ADAPTER_INVALID_RESPONSE', 'Tavily extract response did not match the bounded schema.');
    }

    const references: SourceReference[] = [];
    for (const item of parsed.data.results ?? []) {
      const safeUrl = safePublicHttpUrl(item.url);
      if (!safeUrl) continue;
      const content = (item.rawContent ?? item.raw_content ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/g, ' ').trim();
      const excerpt = boundedExcerpt(content, 580);
      if (!excerpt) continue;
      references.push({
        id: `tavily-ext-${sha256Hex(`${safeUrl}|${focusQuery ?? ''}`).slice(0, 16)}`,
        title: cleanLabel(item.title, safeUrl),
        unitId: 'public-web',
        version: 'tavily-extract-v1',
        excerpt,
        kind: 'web',
        maySpeak: true,
        mayDisplay: true,
        url: safeUrl
      });
    }
    if (options?.useCache !== false && references.length > 0) {
      setCached(cacheKey, references);
    }
    return references;
  } catch (error) {
    if (error instanceof ContextRepositoryError) throw error;
    if (error instanceof TavilyRequestError) {
      throw new ContextRepositoryError('WEB_ADAPTER_HTTP_ERROR', 'Tavily extract returned an HTTP error.', { status: error.status });
    }
    if (error instanceof Error && (/timeout|timed out|abort/i.test(error.message) || error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ContextRepositoryError('WEB_ADAPTER_TIMEOUT', 'Tavily extract timed out.');
    }
    throw new ContextRepositoryError('WEB_ADAPTER_NETWORK_ERROR', 'Tavily extract failed before a response was received.');
  } finally {
    if (timer) clearTimeout(timer);
  }
}
