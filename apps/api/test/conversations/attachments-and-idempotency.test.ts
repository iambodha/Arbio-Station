import { createHash } from 'node:crypto';
import {
  AttachmentAccessSchema,
  AttachmentUploadSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import { systemClock } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import { operationsOf } from '../../src/composition/operations.js';
import { MAX_ATTACHMENT_BYTES } from '../../src/conversations/routes.js';
import { importArbioPack } from '../../src/data/import/index.js';
import { loadEnv } from '../../src/env.js';
import { createIdempotency, type IdempotencyStore } from '../../src/http/idempotency-store.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { TEST_CIPHER } from '../evidence/fixture.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';

const S01 = 'rsv-3eeb36b503f1';
const S09 = 'rsv-c3c3c18f9dec';
const SHA256 = createHash('sha256').update('sample-photo-bytes').digest('hex');

describe('/v1 attachments + HTTP idempotency failed-processing retry', () => {
  let t: TestApp;
  let staffCookie: string;
  let tokenS01: string;
  let tokenS09: string;
  let convS01: string;

  beforeAll(async () => {
    const env = loadEnv(testEnvVars());
    const guestTokens = createGuestTokens({
      secret: env.guestTokenSecret,
      clock: systemClock,
      checkOutOf: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    t = await createTestApp({
      guestTokens,
      operations: { cipher: TEST_CIPHER },
    });
    await importArbioPack(t.database.db, { dataDir: DEFAULT_DATA_DIR, cipher: TEST_CIPHER });
    staffCookie = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));
    tokenS01 = (await guestTokens.issue(S01)).token;
    tokenS09 = (await guestTokens.issue(S09)).token;

    const opened = await jsonRequest(
      t,
      'POST',
      '/v1/conversations',
      { channel: 'web_chat', language: 'en' },
      undefined,
      { authorization: `Bearer ${tokenS01}`, 'idempotency-key': 'att-open-conv-01' },
    );
    expect(opened.status).toBe(201);
    convS01 = ((await opened.json()) as { conversation: { id: string } }).conversation.id;
  }, 120_000);

  afterAll(async () => {
    await operationsOf(t.deps).conversations.idle();
    await t?.close();
  });

  it('creates an attachment (201) and serves metadata + signed download URL (200) to owner and staff only', async () => {
    const createdRes = await jsonRequest(
      t,
      'POST',
      `/v1/conversations/${convS01}/attachments`,
      {
        purpose: 'problem_photo',
        mediaType: 'image/jpeg',
        sizeBytes: 2048,
        sha256: SHA256,
      },
      undefined,
      { authorization: `Bearer ${tokenS01}`, 'idempotency-key': 'att-create-0001' },
    );
    expect(createdRes.status).toBe(201);
    const created = AttachmentUploadSchema.parse(await createdRes.json());
    expect(created.attachment.purpose).toBe('problem_photo');
    expect(created.attachment.mediaType).toBe('image/jpeg');
    expect(created.upload.method).toBe('PUT');
    expect(created.upload.url).toMatch(/^https:\/\//);

    // Owner guest can read it (200).
    const ownGet = await jsonRequest(
      t,
      'GET',
      `/v1/attachments/${created.attachment.id}`,
      undefined,
      undefined,
      { authorization: `Bearer ${tokenS01}` },
    );
    expect(ownGet.status).toBe(200);
    const access = AttachmentAccessSchema.parse(await ownGet.json());
    expect(access.attachment.id).toBe(created.attachment.id);
    expect(access.download?.url).toMatch(/^https:\/\//);

    // Authorized staff can read it (200).
    const staffGet = await jsonRequest(
      t,
      'GET',
      `/v1/attachments/${created.attachment.id}`,
      undefined,
      staffCookie,
    );
    expect(staffGet.status).toBe(200);

    // Another guest (S09) can NEVER read S01's attachment or upload into S01's conversation (404).
    const foreignGet = await jsonRequest(
      t,
      'GET',
      `/v1/attachments/${created.attachment.id}`,
      undefined,
      undefined,
      { authorization: `Bearer ${tokenS09}` },
    );
    expect(foreignGet.status).toBe(404);

    const foreignCreate = await jsonRequest(
      t,
      'POST',
      `/v1/conversations/${convS01}/attachments`,
      {
        purpose: 'problem_photo',
        mediaType: 'image/png',
        sizeBytes: 1024,
        sha256: SHA256,
      },
      undefined,
      { authorization: `Bearer ${tokenS09}`, 'idempotency-key': 'att-foreign-0001' },
    );
    expect(foreignCreate.status).toBe(404);
  });

  it('enforces allowed media types (415) and <= 10 MiB size limit (413)', async () => {
    for (const [idx, mediaType] of ['text/html', 'image/svg+xml', 'application/pdf'].entries()) {
      const badType = await jsonRequest(
        t,
        'POST',
        `/v1/conversations/${convS01}/attachments`,
        {
          purpose: 'problem_photo',
          mediaType,
          sizeBytes: 1024,
          sha256: SHA256,
        },
        undefined,
        { authorization: `Bearer ${tokenS01}`, 'idempotency-key': `att-bad-type-00${idx}` },
      );
      expect(badType.status).toBe(415);
      expect(await badType.json()).toMatchObject({ type: 'unsupported_media_type' });
    }

    for (const [idx, sizeBytes] of [MAX_ATTACHMENT_BYTES + 1, 30 * 1024 * 1024].entries()) {
      const tooLarge = await jsonRequest(
        t,
        'POST',
        `/v1/conversations/${convS01}/attachments`,
        {
          purpose: 'problem_photo',
          mediaType: 'image/webp',
          sizeBytes,
          sha256: SHA256,
        },
        undefined,
        { authorization: `Bearer ${tokenS01}`, 'idempotency-key': `att-too-large-00${idx}` },
      );
      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toMatchObject({ type: 'payload_too_large' });
    }
  });

  it('does not cache 202 { processing: "failed" } in HTTP idempotency store, allowing client retry with same key', async () => {
    const ops = operationsOf(t.deps);
    const originalInterpret = ops.intelligence.interpretTurn.bind(ops.intelligence);
    let failOnce = true;
    ops.intelligence.interpretTurn = async (...args) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient central failure');
      }
      return originalInterpret(...args);
    };
    try {
      const turnId = 'trn_idemretry0001';
      const body = {
        schemaVersion: 1,
        turnId,
        revision: 1,
        speaker: 'guest',
        text: { original: 'The heating is broken', language: 'en' },
        final: true,
        observedAt: '2026-11-28T10:00:00.000Z',
      };
      const headers = {
        authorization: `Bearer ${tokenS01}`,
        'idempotency-key': `${turnId}:1`,
      };
      const first = await jsonRequest(
        t,
        'POST',
        `/v1/conversations/${convS01}/turns`,
        body,
        undefined,
        headers,
      );
      expect(first.status).toBe(202);
      const ack1 = TurnAckSchema.parse(await first.json());
      expect(ack1.processing).toBe('failed');

      // Retry with the SAME Idempotency-Key must re-run (NOT replay the cached failed 202).
      const second = await jsonRequest(
        t,
        'POST',
        `/v1/conversations/${convS01}/turns`,
        body,
        undefined,
        headers,
      );
      expect(second.status).toBe(202);
      expect(second.headers.get('idempotency-replayed')).toBe('true');
      const ack2 = TurnAckSchema.parse(await second.json());
      expect(ack2.processing).toBe('done');
      expect(ack2.caseIds).toHaveLength(1);

      // Third attempt now hits the finalized HTTP idempotency cache.
      const third = await jsonRequest(
        t,
        'POST',
        `/v1/conversations/${convS01}/turns`,
        body,
        undefined,
        headers,
      );
      expect(third.status).toBe(202);
      expect(third.headers.get('idempotency-replayed')).toBe('true');
      expect(TurnAckSchema.parse(await third.json()).caseIds).toEqual(ack2.caseIds);
    } finally {
      ops.intelligence.interpretTurn = originalInterpret;
    }
  });

  it('releases reservation when 202 response wraps { ack: { processing: "failed" } }', async () => {
    let released = 0;
    let completed = 0;
    const store: IdempotencyStore = {
      reserve: async () => ({ kind: 'reserved' }),
      complete: async () => {
        completed += 1;
      },
      release: async () => {
        released += 1;
      },
    };
    const idem = createIdempotency({
      store,
      now: () => new Date(),
      tenantOf: () => 'ten_0123456789abcdef' as never,
    });
    const req = {
      method: 'POST',
      originalUrl: '/v1/test',
      headers: {},
    } as never;
    const res = {
      statusCode: 202,
      locals: {
        principal: { kind: 'service', clientId: 'voice' },
      },
      getHeader: () => undefined,
      json: () => res,
      send: () => res,
      on: () => res,
    } as never;
    await idem.begin({ operationId: 'submitTurn' } as never, 'key-wrapped-fail', req, res);
    (res as { json: (b: unknown) => unknown }).json({ ack: { processing: 'failed' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(released).toBe(1);
    expect(completed).toBe(0);
  });
});
