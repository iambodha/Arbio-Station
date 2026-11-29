import { SimulatedClock } from '@arbio-station/tickets';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createErrorHandler } from '../src/errors.js';
import { jsonBodyOf } from '../src/http/body.js';
import { silentLogger } from '../src/logging/logger.js';
import { DEFAULT_BODY_LIMITS, requestSizeLimit } from '../src/security/body-limit.js';
import {
  createMemoryReplayCache,
  requireWebhookSignature,
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
  verifyWebhookSignature,
} from '../src/security/hmac.js';
import { type RequestFn, type Served, serve } from './helpers/http.js';

const SECRET = 'test-webhook-secret-0123456789abcdef';
const HMAC_VECTOR = 'ed9cb424dd0b31e2a534ea3506ee23078fd79e50cfedf07ae80b60c3993e9ad5';
const NOW = '2026-11-28T10:00:00Z';
const nowSeconds = Math.floor(new Date(NOW).getTime() / 1000);

const servers: Served[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const setup = async () => {
  const clock = new SimulatedClock(NOW);
  const app = express();
  app.use(requestSizeLimit(DEFAULT_BODY_LIMITS));
  app.use(
    '/intake',
    requireWebhookSignature({ secret: SECRET, clock, replayCache: createMemoryReplayCache(clock) }),
  );
  app.post('/intake/echo', (req, res) => {
    res.json({ raw: res.locals.rawBody, parsed: jsonBodyOf(req) });
  });
  app.use(createErrorHandler(silentLogger));
  const served = await serve(app);
  servers.push(served);
  return { app: served.request, clock };
};

const send = (app: RequestFn, body: string, headers: Record<string, string>): Promise<Response> =>
  app('/intake/echo', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });

const signed = (body: string, ts = nowSeconds, secret = SECRET) => ({
  [TIMESTAMP_HEADER]: String(ts),
  [SIGNATURE_HEADER]: signWebhook(secret, ts, body),
});

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe('webhook HMAC (x-arbio-timestamp + x-arbio-signature)', () => {
  const body = JSON.stringify({ extractionId: 'ext-1', category: 'heating_hot_water' });

  it('accepts a correctly signed request and exposes the exact raw body', async () => {
    const { app } = await setup();
    const res = await send(app, body, signed(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ raw: body, parsed: JSON.parse(body) });
  });

  it('signature = sha256=hex(HMAC-SHA256(secret, timestamp + "." + rawBody))', () => {
    // printf '%s' '1795860000.{}' | openssl dgst -sha256 -hmac 'k'
    expect(signWebhook('k', 1795860000, '{}')).toBe(`sha256=${HMAC_VECTOR}`);
    expect(signWebhook('k', 1, 'a')).not.toBe(signWebhook('k', 1, 'b'));
    expect(signWebhook('k', 1, 'a')).not.toBe(signWebhook('k', 2, 'a'));
  });

  it('rejects a bad signature (wrong secret, edited body, malformed header)', async () => {
    const { app } = await setup();
    const wrongSecret = await send(
      app,
      body,
      signed(body, nowSeconds, 'another-secret-0123456789abcdef'),
    );
    expect(wrongSecret.status).toBe(401);
    expect(await codeOf(wrongSecret)).toBe('WEBHOOK_SIGNATURE_INVALID');

    const edited = await send(app, body.replace('ext-1', 'ext-2'), signed(body));
    expect(await codeOf(edited)).toBe('WEBHOOK_SIGNATURE_INVALID');

    const malformed = await send(app, body, {
      [TIMESTAMP_HEADER]: String(nowSeconds),
      [SIGNATURE_HEADER]: 'md5=abc',
    });
    expect(malformed.status).toBe(401);
    expect(await codeOf(malformed)).toBe('WEBHOOK_SIGNATURE_INVALID');
  });

  it('rejects stale and future timestamps outside ±300 s, and non-numeric ones', async () => {
    const { app } = await setup();
    const stale = await send(app, body, signed(body, nowSeconds - 301));
    expect(stale.status).toBe(401);
    expect(await codeOf(stale)).toBe('WEBHOOK_TIMESTAMP_STALE');
    expect(await codeOf(await send(app, body, signed(body, nowSeconds + 301)))).toBe(
      'WEBHOOK_TIMESTAMP_STALE',
    );
    expect((await send(app, body, signed(body, nowSeconds - 299))).status).toBe(200);
    const invalid = await send(app, body, {
      [TIMESTAMP_HEADER]: '2026-11-28T10:00:00Z',
      [SIGNATURE_HEADER]: signWebhook(SECRET, '2026-11-28T10:00:00Z', body),
    });
    expect(await codeOf(invalid)).toBe('WEBHOOK_TIMESTAMP_INVALID');
  });

  it('rejects a replay of an accepted request inside the window', async () => {
    const { app, clock } = await setup();
    const headers = signed(body);
    expect((await send(app, body, headers)).status).toBe(200);
    clock.advanceMinutes(1);
    const replay = await send(app, body, headers);
    expect(replay.status).toBe(401);
    expect(await codeOf(replay)).toBe('WEBHOOK_REPLAY');
  });

  it('rejects missing headers', async () => {
    const { app } = await setup();
    const variants: Record<string, string>[] = [
      {},
      { [TIMESTAMP_HEADER]: String(nowSeconds) },
      { [SIGNATURE_HEADER]: 'sha256=00' },
    ];
    for (const headers of variants) {
      const res = await send(app, body, headers);
      expect(res.status).toBe(401);
      expect(await codeOf(res)).toBe('WEBHOOK_SIGNATURE_MISSING');
    }
  });

  it('verifyWebhookSignature is pure and reports typed codes', () => {
    const ok = verifyWebhookSignature({
      secret: SECRET,
      timestampHeader: String(nowSeconds),
      signatureHeader: signWebhook(SECRET, nowSeconds, 'x'),
      rawBody: 'x',
      nowMs: nowSeconds * 1000,
    });
    expect(ok).toMatchObject({ ok: true, timestamp: nowSeconds });
  });
});
