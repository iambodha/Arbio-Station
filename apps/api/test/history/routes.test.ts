import {
  FeedbackPageSchema,
  FeedbackSchema,
  HistoricalConversationHitPageSchema,
  HistoricalResolutionHitPageSchema,
} from '@arbio-station/contracts';
import { SimulatedClock } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sourceIdOf } from '../../src/data/import/ids.js';
import type { Database } from '../../src/db/client.js';
import { importedDatabase, SNAPSHOT, TENANT, TEST_CIPHER } from '../evidence/fixture.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';

describe('/v1 history routes (historical resolutions, historical conversations, feedback)', () => {
  let database: Database;
  let t: TestApp;
  let leadCookie: string;
  let memberCookie: string;

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    t = await createTestApp(
      {
        clock: new SimulatedClock(SNAPSHOT),
        operations: { cipher: TEST_CIPHER },
      },
      {},
      { database },
    );
    leadCookie = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));
    memberCookie = await signInWithTotp(t, await provision(t, staffSpec({ role: 'member' })));
  });

  afterAll(async () => {
    await t.close();
    await database.close();
  });

  it('GET /v1/history/resolutions returns ranked contract hits', async () => {
    const res = await jsonRequest(
      t,
      'GET',
      '/v1/history/resolutions?q=heating+boiler+F.28&unitId=unt-a80ad179fd0b',
      undefined,
      memberCookie,
    );
    expect(res.status).toBe(200);
    const page = HistoricalResolutionHitPageSchema.parse(await res.json());
    expect(page.data.length).toBeGreaterThan(0);
    expect(page.data[0]?.sourceId).toBe(
      sourceIdOf(TENANT, 'historical_resolutions', 'hr-wo-31360996'),
    );
    expect(page.data[0]?.verified).toBe(true);
  });

  it('GET /v1/history/conversations returns scrubbed conversation matches', async () => {
    const res = await jsonRequest(
      t,
      'GET',
      '/v1/history/conversations?reservationId=rsv-198d6c3f0eda',
      undefined,
      memberCookie,
    );
    expect(res.status).toBe(200);
    const page = HistoricalConversationHitPageSchema.parse(await res.json());
    expect(page.data).toHaveLength(1);
    expect(page.data[0]?.sourceId).toBe(
      sourceIdOf(TENANT, 'conversations', 'd587d360-6b38-477e-abde-294f2156ba58'),
    );
    expect(page.data[0]?.excerpt).not.toMatch(/\b\d{6}\b/);
  });

  it('POST /v1/feedback (201) and GET /v1/feedback (200) scrub secrets and enforce scopes', async () => {
    const created = await jsonRequest(
      t,
      'POST',
      '/v1/feedback',
      {
        caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
        runId: 'run_01jdq7m3k2a9x8c7v6b5n4m3k2',
        target: { kind: 'run', id: 'run_01jdq7m3k2a9x8c7v6b5n4m3k2' },
        category: 'wrong_action',
        originalRecommendation: 'Send door code: 5517# directly in chat',
        correction: 'Never paste door code: 5517# in chat; use approved backup release',
        rationale: 'Access secrets must stay vaulted',
      },
      memberCookie,
      { 'idempotency-key': 'feedback-create-0001' },
    );
    expect(created.status).toBe(201);
    const fb = FeedbackSchema.parse(await created.json());
    expect(fb.correction).not.toContain('5517');
    expect(fb.correction).toMatch(/⟦secret:(door_code|access_code):sec_[0-9a-f]{32}⟧/);

    // feedback:read is a lead+ scope; a member receives 403 insufficient_scope.
    const denied = await jsonRequest(
      t,
      'GET',
      '/v1/feedback?caseId=cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
      undefined,
      memberCookie,
    );
    expect(denied.status).toBe(403);

    const listed = await jsonRequest(
      t,
      'GET',
      '/v1/feedback?caseId=cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
      undefined,
      leadCookie,
    );
    expect(listed.status).toBe(200);
    const page = FeedbackPageSchema.parse(await listed.json());
    expect(page.data.map((x) => x.id)).toEqual([fb.id]);
  });
});
