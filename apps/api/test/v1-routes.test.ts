import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createTestApp, type TestApp } from './helpers/app.js';

/**
 * The "one API" guard (E-010): every operation of docs/api/openapi.yaml is registered under
 * /v1 with its method + path and answers as that operationId; nothing else lives under /v1.
 */

type Json = Record<string, unknown>;
const SPEC = parse(
  readFileSync(fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url)), 'utf8'),
) as { paths: Record<string, Record<string, Json>> };

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const specOps = Object.entries(SPEC.paths).flatMap(([path, item]) =>
  METHODS.filter((m) => item[m]).map((method) => ({
    method: method.toUpperCase(),
    path,
    honoPath: path.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1'),
    operationId: String((item[method] as Json).operationId),
  })),
);

/** A syntactically valid sample value per path parameter. */
const SAMPLE: Readonly<Record<string, string>> = {
  adapterId: 'pms.arbio_pack',
  conversationId: 'cnv_01jdq7m3k2a9x8c7v6b5n4m3k2',
  attachmentId: 'att_01jdq7m3k2a9x8c7v6b5n4m3k2',
  caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
  subticketId: 'tsk_01jdq7m3k2a9x8c7v6b5n4m3k2',
  viewId: 'vw_01jdq7m3k2a9x8c7v6b5n4m3k2',
  resolutionId: 'res_01jdq7m3k2a9x8c7v6b5n4m3k2',
  problemId: 'prb_01jdq7m3k2a9x8c7v6b5n4m3k2',
  incidentId: 'inc_01jdq7m3k2a9x8c7v6b5n4m3k2',
  toolId: 'comms.send_guest_message',
  actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
  approvalId: 'apr_01jdq7m3k2a9x8c7v6b5n4m3k2',
  suggestionId: 'sug_01jdq7m3k2a9x8c7v6b5n4m3k2',
  runId: 'run_01jdq7m3k2a9x8c7v6b5n4m3k2',
  sourceId: 'src_01jdq7m3k2a9x8c7v6b5n4m3k2',
  followupId: 'fup_01jdq7m3k2a9x8c7v6b5n4m3k2',
  requestId: 'req_01jdq7m3k2a9x8c7v6b5n4m3k2',
  notificationId: 'ntf_01jdq7m3k2a9x8c7v6b5n4m3k2',
  propertyId: 'bld-0a1b2c3d4e5f',
  unitId: 'unt-a80ad179fd0b',
  reservationId: 'rsv-3eeb36b503f1',
  staffId: 'lena.hartmann',
};

const concrete = (path: string): string =>
  path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    const value = SAMPLE[name];
    if (!value) throw new Error(`no sample for {${name}}`);
    return value;
  });

describe('/v1 = docs/api/openapi.yaml', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const registeredV1 = (): Set<string> =>
    new Set(
      t.app.routes
        .filter((r) => r.method !== 'ALL' && r.path.startsWith('/v1/'))
        .map((r) => `${r.method} ${r.path}`),
    );

  it('the spec is non-trivial', () => {
    expect(specOps.length).toBeGreaterThan(100);
  });

  it('registers every spec operation (method + path)', () => {
    const registered = registeredV1();
    const missing = specOps
      .map((o) => `${o.method} ${o.honoPath}`)
      .filter((key) => !registered.has(key));
    expect(missing).toEqual([]);
  });

  it('registers nothing under /v1 that is not in the spec', () => {
    const specKeys = new Set(specOps.map((o) => `${o.method} ${o.honoPath}`));
    const extra = [...registeredV1()].filter((key) => !specKeys.has(key));
    expect(extra).toEqual([]);
  });

  it('every operation answers as itself: 501 problem+json { type: not_implemented, operationId }', async () => {
    const wrong: string[] = [];
    for (const o of specOps) {
      const init: RequestInit = { method: o.method };
      if (o.method !== 'GET') {
        init.headers = { 'content-type': 'application/json', 'idempotency-key': 'test-key-0001' };
        init.body = '{}';
      }
      const res = await t.app.request(concrete(o.path), init);
      const body = (await res.json()) as Json;
      const ok =
        res.status === 501 &&
        (res.headers.get('content-type') ?? '').startsWith('application/problem+json') &&
        body.type === 'not_implemented' &&
        body.status === 501 &&
        body.operationId === o.operationId &&
        typeof body.requestId === 'string';
      if (!ok) wrong.push(`${o.method} ${o.path} → ${res.status} ${JSON.stringify(body)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('answers unknown /v1 paths with 404 problem+json', async () => {
    const res = await t.app.request('/v1/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ type: 'not_found', status: 404, title: 'Not found' });
  });

  it('keeps the legacy surface working next to /v1', async () => {
    const health = await t.app.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', demoMode: false });
    const legacy404 = await t.app.request('/nope');
    expect(await legacy404.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    const me = await t.app.request('/me');
    expect(me.status).toBe(401);
    expect(await me.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('lets browsers send the v1 headers (CORS)', async () => {
    const res = await t.app.request('/v1/cases/cas_01jdq7m3k2a9x8c7v6b5n4m3k2/claim', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'idempotency-key,if-match,content-type',
      },
    });
    const allowed = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    expect(allowed).toContain('idempotency-key');
    expect(allowed).toContain('if-match');
    expect(allowed).toContain('last-event-id');
  });
});
