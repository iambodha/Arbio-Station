import { afterEach, describe, expect, it, vi } from 'vitest';
import { getQontextIntegrationStatus, searchPublicWebWithFetch, searchQontext } from './index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('optional Tavily adapter', () => {
  afterEach(() => {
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
