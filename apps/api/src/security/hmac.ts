import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Clock } from '@arbio-station/tickets';
import type { RequestHandler } from 'express';
import { ApiError, type ApiErrorCode } from '../errors.js';
import { rawBodyOf } from '../http/body.js';
import { headerOf } from '../http/request.js';

/**
 * Signed webhooks for /intake/* (extraction service, voice/chat bot, devices).
 *
 *   x-arbio-timestamp: <unix seconds>
 *   x-arbio-signature: sha256=<hex HMAC-SHA256(INTAKE_WEBHOOK_SECRET, timestamp + "." + rawBody)>
 *
 * The timestamp must be within ±300 s of the server clock; a signature is accepted once
 * (replay cache for the window). Comparison is constant-time. Failures → 401 typed errors.
 */

export const TIMESTAMP_HEADER = 'x-arbio-timestamp';
export const SIGNATURE_HEADER = 'x-arbio-signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Remembers accepted signatures until they could no longer pass the timestamp check. */
export interface ReplayCache {
  /** Returns true if `key` was already recorded (a replay); records it otherwise. */
  checkAndRecord(key: string, expiresAtMs: number): boolean;
}

export const DEFAULT_MAX_REPLAY_ENTRIES = 50_000;

export const createMemoryReplayCache = (
  clock: Clock,
  maxEntries = DEFAULT_MAX_REPLAY_ENTRIES,
): ReplayCache => {
  const seen = new Map<string, number>();
  const prune = (now: number): void => {
    for (const [k, exp] of seen) if (exp <= now) seen.delete(k);
  };
  return {
    checkAndRecord: (key, expiresAtMs) => {
      const now = clock.now().getTime();
      const existing = seen.get(key);
      if (existing !== undefined) {
        if (existing > now) return true;
        seen.delete(key);
      }
      if (seen.size >= maxEntries) {
        prune(now);
        if (seen.size >= maxEntries) return true;
      }
      seen.set(key, expiresAtMs);
      return false;
    },
  };
};

/** The signature header value for a body (for callers and tests). */
export const signWebhook = (secret: string, timestamp: number | string, rawBody: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;

export type WebhookCheck =
  | { readonly ok: true; readonly timestamp: number; readonly digest: string }
  | { readonly ok: false; readonly code: ApiErrorCode; readonly message: string };

export interface VerifyWebhookInput {
  readonly secret: string;
  readonly timestampHeader: string | undefined;
  readonly signatureHeader: string | undefined;
  readonly rawBody: string;
  readonly nowMs: number;
  readonly toleranceSeconds?: number;
}

/** Pure check of one request (no replay state). */
export const verifyWebhookSignature = (input: VerifyWebhookInput): WebhookCheck => {
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (!input.timestampHeader || !input.signatureHeader) {
    return {
      ok: false,
      code: 'WEBHOOK_SIGNATURE_MISSING',
      message: `${TIMESTAMP_HEADER} and ${SIGNATURE_HEADER} headers are required`,
    };
  }
  if (!/^\d{1,12}$/.test(input.timestampHeader)) {
    return {
      ok: false,
      code: 'WEBHOOK_TIMESTAMP_INVALID',
      message: 'Timestamp must be unix seconds',
    };
  }
  const timestamp = Number(input.timestampHeader);
  if (Math.abs(input.nowMs / 1000 - timestamp) > tolerance) {
    return {
      ok: false,
      code: 'WEBHOOK_TIMESTAMP_STALE',
      message: `Timestamp outside the ±${tolerance}s window`,
    };
  }
  const match = /^sha256=([0-9a-f]{64})$/.exec(input.signatureHeader);
  const expected = createHmac('sha256', input.secret)
    .update(`${input.timestampHeader}.${input.rawBody}`, 'utf8')
    .digest();
  const given = match?.[1] ? Buffer.from(match[1], 'hex') : Buffer.alloc(expected.length);
  // Always compare (constant time), even when the header was malformed.
  const equal = timingSafeEqual(given, expected) && match !== null;
  if (!equal) {
    return { ok: false, code: 'WEBHOOK_SIGNATURE_INVALID', message: 'Invalid signature' };
  }
  return { ok: true, timestamp, digest: expected.toString('hex') };
};

export interface WebhookOptions {
  readonly secret: string;
  readonly clock: Clock;
  readonly replayCache: ReplayCache;
  readonly toleranceSeconds?: number;
}

/**
 * Middleware for /intake/*: verifies the signature over the exact raw body (as read by the
 * body limit, http/body.ts) and exposes it as res.locals.rawBody.
 */
export const requireWebhookSignature = (options: WebhookOptions): RequestHandler => {
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  return (req, res, next) => {
    const rawBody = rawBodyOf(req);
    const check = verifyWebhookSignature({
      secret: options.secret,
      timestampHeader: headerOf(req, TIMESTAMP_HEADER),
      signatureHeader: headerOf(req, SIGNATURE_HEADER),
      rawBody,
      nowMs: options.clock.now().getTime(),
      toleranceSeconds: tolerance,
    });
    if (!check.ok) throw new ApiError(401, check.code, check.message);
    const replayUntil = (check.timestamp + tolerance + 1) * 1000;
    if (options.replayCache.checkAndRecord(check.digest, replayUntil)) {
      throw new ApiError(401, 'WEBHOOK_REPLAY', 'This request was already received');
    }
    res.locals.rawBody = rawBody;
    next();
  };
};
