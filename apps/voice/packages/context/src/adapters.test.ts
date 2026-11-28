import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearTavilyCache,
  extractPublicPageWithFetch,
  getQontextIntegrationStatus,
  searchPublicWebWithFetch,
  searchQontext
} from './index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('optional Tavily adapter', () => {
  afterEach(() => {
    clearTavilyCache();
    vi.useRealTimers();
  });

  it('uses the fixed Tavily endpoint, sends only the public query, applies result limits and filters unsafe URLs', async () => {
    const calls: { input: string | URL; body?: unknown; authorization?: string; signal?: AbortSignal; redirect?: string; credentials?: string }[] = [];
    const fetchImplementation = async (input: string | URL, init?: { body?: string; headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'error' | 'follow' | 'manual'; credentials?: 'omit' | 'same-origin' | 'include' }): Promise<Response> => {
      calls.push({
        input,
        body: init?.body === undefined ? undefined : JSON.parse(init.body),
        authorization: init?.headers?.authorization,
        signal: init?.signal,
        redirect: init?.redirect,
        credentials: init?.credentials
      });
      return jsonResponse({
        results: [
          { title: 'Synthetic public result', url: 'https://example.com/public-info', content: 'Public information excerpt.' },
          { title: 'Duplicate', url: 'https://example.com/public-info', content: 'Duplicate excerpt.' },
          { title: 'Loopback', url: 'http://127.0.0.1/private', content: 'Must be filtered.' },
          { title: 'Wrong scheme', url: 'ftp://example.com/file', content: 'Must be filtered.' },
          { title: 'Empty', url: 'https://example.com/empty', content: '' },
          { title: 'Second public result', url: 'https://example.org/info', content: 'Second public excerpt.' }
        ]
      });
    };

    const results = await searchPublicWebWithFetch({ apiKey: 'dummy-tavily-key' }, 'public museums near Berlin centre', fetchImplementation);
    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.input)).toBe('https://api.tavily.com/search');
    expect(calls[0]?.authorization).toBe('Bearer dummy-tavily-key');
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.redirect).toBe('error');
    expect(calls[0]?.credentials).toBe('omit');
    expect(calls[0]?.body).toMatchObject({
      query: 'public museums near Berlin centre',
      max_results: 5,
      search_depth: 'basic',
      include_answer: false,
      include_raw_content: false
    });
    expect(JSON.stringify(calls[0]?.body)).not.toContain('dummy-tavily-key');

    expect(results).toHaveLength(2);
    expect(results.every(result => result.kind === 'web' && result.unitId === 'public-web')).toBe(true);
    expect(results.some(result => result.excerpt.includes('Must be filtered'))).toBe(false);
    expect(results[0]?.id).toMatch(/^tavily-[a-f0-9]{20}$/u);
  });

  it('rejects credential/identifier-shaped public queries before any network call', async () => {
    let called = false;
    const fetchImplementation = async (): Promise<Response> => {
      called = true;
      return jsonResponse({ results: [] });
    };
    await expect(searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'wifi password for booking id 123456789',
      fetchImplementation
    )).rejects.toMatchObject({ code: 'WEB_QUERY_PRIVATE' });
    expect(called).toBe(false);
  });

  it('rejects malformed, oversize and HTTP-error responses safely', async () => {
    await expect(searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'public transport in Berlin',
      async () => new Response('not json', { status: 200 })
    )).rejects.toMatchObject({ code: 'WEB_ADAPTER_INVALID_RESPONSE' });

    const largeContent = 'x'.repeat(300 * 1024);
    await expect(searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'public transport in Berlin',
      async () => jsonResponse({ results: [{ title: 'large', url: 'https://example.com', content: largeContent }] })
    )).rejects.toMatchObject({ code: 'WEB_ADAPTER_INVALID_RESPONSE' });

    await expect(searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'public transport in Berlin',
      async () => jsonResponse({ results: [] }, 503)
    )).rejects.toMatchObject({ code: 'WEB_ADAPTER_HTTP_ERROR' });
  });

  it('times out an unresponsive search instead of waiting forever', async () => {
    vi.useFakeTimers();
    const fetchImplementation = (_input: string | URL, init?: { signal?: AbortSignal }): Promise<Response> => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')), { once: true });
    });
    const pending = searchPublicWebWithFetch({ apiKey: 'dummy-tavily-key' }, 'public parks in Berlin', fetchImplementation);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'WEB_ADAPTER_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(5_100);
    await assertion;
  });

  it('supports fast search depth, country/time filters, safe URL preservation and TTL caching', async () => {
    let callCount = 0;
    const capturedBodies: unknown[] = [];
    const fetchImplementation = async (_input: string | URL, init?: { body?: string }): Promise<Response> => {
      callCount += 1;
      if (init?.body) capturedBodies.push(JSON.parse(init.body));
      return jsonResponse({
        results: [
          {
            title: 'Berlin Weather Today',
            url: 'https://weather.example.com/berlin',
            content: 'Currently 5°C and partly cloudy in Prenzlauer Berg.',
            published_date: '2026-11-28'
          }
        ]
      });
    };

    const first = await searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'weather temperature in Prenzlauer Berg 10437 Berlin today',
      fetchImplementation,
      {
        searchDepth: 'fast',
        country: 'germany',
        timeRange: 'day',
        chunksPerSource: 3,
        useCache: true
      }
    );
    const second = await searchPublicWebWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'weather temperature in Prenzlauer Berg 10437 Berlin today',
      fetchImplementation,
      {
        searchDepth: 'fast',
        country: 'germany',
        timeRange: 'day',
        chunksPerSource: 3,
        useCache: true
      }
    );

    expect(callCount).toBe(1);
    expect(capturedBodies[0]).toMatchObject({
      search_depth: 'fast',
      time_range: 'day',
      chunks_per_source: 3
    });
    expect(capturedBodies[0]).not.toHaveProperty('country');
    expect(first).toHaveLength(1);
    expect(first[0]?.url).toBe('https://weather.example.com/berlin');
    expect(first[0]?.version).toBe('tavily-fast-v1');
    expect(second).toEqual(first);
  });

  it('extracts public web pages safely and blocks loopback/metadata SSRF URLs before network calls', async () => {
    let called = false;
    await expect(
      extractPublicPageWithFetch(
        { apiKey: 'dummy-tavily-key' },
        'http://127.0.0.1:8080/internal',
        async () => {
          called = true;
          return jsonResponse({ results: [] });
        }
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(called).toBe(false);

    const extractedBodies: unknown[] = [];
    const extracted = await extractPublicPageWithFetch(
      { apiKey: 'dummy-tavily-key' },
      'https://cafe-kornfeld.example.com/menu',
      async (input, init) => {
        expect(String(input)).toBe('https://api.tavily.com/extract');
        if (init?.body) extractedBodies.push(JSON.parse(init.body));
        return jsonResponse({
          results: [
            {
              url: 'https://cafe-kornfeld.example.com/menu',
              title: 'Café Kornfeld Menu',
              raw_content: 'Open Sundays until 13:00. Vegan sourdough brunch available.'
            }
          ]
        });
      },
      { focusQuery: 'Sunday opening hours vegan brunch', chunksPerSource: 3 }
    );

    expect(extractedBodies[0]).toMatchObject({
      urls: ['https://cafe-kornfeld.example.com/menu'],
      extract_depth: 'basic',
      format: 'text',
      query: 'Sunday opening hours vegan brunch',
      chunks_per_source: 3
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.url).toBe('https://cafe-kornfeld.example.com/menu');
    expect(extracted[0]?.excerpt).toContain('Open Sundays until 13:00');
  });
});

describe('Qontext adapter boundary', () => {
  it('reports unconfigured and configured-but-unverified states honestly without probing the network', () => {
    expect(getQontextIntegrationStatus()).toMatchObject({ configured: false, state: 'unconfigured' });
    expect(getQontextIntegrationStatus({ apiKey: 'dummy-qontext-key', apiUrl: 'https://qontext.example.invalid' }))
      .toMatchObject({ configured: false, state: 'unsupported-unverified-contract' });
    expect(getQontextIntegrationStatus({ apiKey: 'dummy-qontext-key', apiUrl: 'https://user:password@example.com' }))
      .toMatchObject({ configured: false, state: 'invalid-url' });
  });

  it('fails closed instead of inventing a Qontext search endpoint', async () => {
    await expect(searchQontext({ apiKey: 'dummy-qontext-key', apiUrl: 'https://qontext.example.invalid' }, 'blankets', 'demo-unit-01'))
      .rejects.toMatchObject({ code: 'QONTEXT_UNSUPPORTED' });
    await expect(searchQontext({}, 'blankets', 'demo-unit-01'))
      .rejects.toMatchObject({ code: 'QONTEXT_UNCONFIGURED' });
  });
});
