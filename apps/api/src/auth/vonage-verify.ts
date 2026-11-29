import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { Vonage } from '@vonage/server-sdk';
import { Channels } from '@vonage/verify2';
import type { Env } from '../env.js';
import { redactString } from '../logging/redact.js';

/**
 * ===============================================================================================
 * Security-Hardened Vonage Verify v2 Adapter (Staff Login 2FA + In-Session Step-Up 2FA)
 * ===============================================================================================
 *
 * Uses the official `@vonage/server-sdk` + `@vonage/verify2` SDKs with asymmetric RS256 Bearer
 * JWT authentication (`VONAGE_APPLICATION_ID` + RSA private key) against all three Verify v2
 * lifecycle endpoints:
 *   1. `POST   https://api.nexmo.com/v2/verify`               — `sendEmailOtp()` (delivery)
 *   2. `POST   https://api.nexmo.com/v2/verify/{request_id}`  — `checkCode()`    (verification)
 *   3. `DELETE https://api.nexmo.com/v2/verify/{request_id}`  — `cancel()`       (active revoke)
 *
 * Defense-in-depth engineering guarantees (verified by `apps/api/test/vonage-2fa.test.ts`):
 * - Zero PIN storage: Vonage generates, delivers, and verifies the 6-digit OTP server-to-server.
 *   Arbio Station never creates, persists, logs, or echoes OTP codes.
 * - Strict key hygiene: PEM files are size-bounded (`<= 16 KiB`), validated against strict PEM
 *   headers before constructing the SDK client, and never logged or surfaced in error text.
 * - Bounded upstream latency: every Verify v2 network call is wrapped in an explicit timeout
 *   (`8s` send/check, `5s` cancel) with clean timer teardown so upstream hangs cannot stall API
 *   workers or leak timers.
 * - Exact status mapping: `200 completed`, `400` wrong PIN, `404/410` expired or max retries,
 *   `409` state conflict, `422` rejected recipient, `429` upstream rate limit, and `503` outage.
 * - Constant-time cryptographic primitives: `HMAC-SHA256`, `SHA-256`, and `crypto.timingSafeEqual`
 *   for challenge context binding and 10-minute signed step-up grants (`arbio.vonage_step_up`).
 * - Redacted diagnostics: every upstream error string passes through `redactString()` so API
 *   keys, JWTs, email addresses, phone numbers, and 4–8 digit codes never reach logs or clients.
 */

/** Hard ceiling for PEM private key file reads (prevents accidental large-file / DoS reads). */
const MAX_PEM_BYTES = 16_384;
/** Bounded upstream timeouts so hung sockets fail cleanly as 503 ADAPTER_UNAVAILABLE. */
const DEFAULT_SEND_TIMEOUT_MS = 8_000;
const DEFAULT_CHECK_TIMEOUT_MS = 8_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;

/** NIST SP 800-63B aligned OTP lifecycle & credit-protection policy constants. */
export const VONAGE_CHANNEL_TIMEOUT_SECONDS = 300;
export const VONAGE_RESEND_COOLDOWN_SECONDS = 60;
export const VONAGE_MAX_SENDS_PER_CHALLENGE = 3;
export const VONAGE_MAX_VERIFY_ATTEMPTS = 3;
export const VONAGE_STEP_UP_TTL_SECONDS = 10 * 60;

/** RFC 2606 / RFC 6761 reserved domains that can never receive real external mail. */
const RESERVED_EMAIL_TLDS = ['.test', '.example', '.invalid', '.localhost'] as const;

export type VonageErrorCode =
  | 'VONAGE_UNCONFIGURED'
  | 'VONAGE_INVALID_KEY'
  | 'UNROUTABLE_RECIPIENT'
  | 'VONAGE_REJECTED'
  | 'VONAGE_RATE_LIMITED'
  | 'VONAGE_UNAVAILABLE';

export class VonageVerifyError extends Error {
  constructor(
    readonly code: VonageErrorCode,
    readonly status: 422 | 429 | 503,
    message: string,
  ) {
    super(redactString(message));
    this.name = 'VonageVerifyError';
  }
}

export interface VonageSendInput {
  readonly toEmail: string;
  readonly brand: string;
  readonly channelTimeoutSeconds?: number;
  readonly clientRef?: string;
}

export interface VonageSendResult {
  readonly requestId: string;
}

export type VonageCheckOutcome =
  | { readonly status: 'verified' }
  | { readonly status: 'invalid_code' }
  | { readonly status: 'expired_or_max_attempts' }
  | { readonly status: 'conflict' }
  | { readonly status: 'rate_limited' };

export interface VonageVerifyClient {
  sendEmailOtp(input: VonageSendInput): Promise<VonageSendResult>;
  checkCode(requestId: string, code: string): Promise<VonageCheckOutcome>;
  cancel(requestId: string): Promise<boolean>;
}

interface RawVerify2Sdk {
  newRequest(params: {
    brand: string;
    codeLength: 6;
    channelTimeout: number;
    clientRef?: string;
    workflow: Array<{ channel: Channels.EMAIL; to: string }>;
  }): Promise<{ requestId?: string }>;
  checkCode(requestId: string, code: string): Promise<string>;
  cancel(requestId: string): Promise<boolean>;
}

const PEM_PATTERN =
  /^-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+-----END (?:RSA )?PRIVATE KEY-----$/;

/** Normalizes inline `\n`-escaped PEM keys and rejects malformed or oversized key payloads. */
export const normalizePemPrivateKey = (raw: string): string | null => {
  const normalized = raw.replace(/\\n/g, '\n').trim();
  if (normalized.length === 0 || Buffer.byteLength(normalized, 'utf8') > MAX_PEM_BYTES) {
    return null;
  }
  return PEM_PATTERN.test(normalized) ? normalized : null;
};

/**
 * Loads the Vonage RSA private key from inline env (`VONAGE_PRIVATE_KEY`) or a bounded local
 * file (`VONAGE_PRIVATE_KEY_PATH`, `<= 16 KiB`). Never includes file paths or key bytes in errors.
 */
export const loadVonagePrivateKey = (env: {
  readonly vonagePrivateKey: string | null;
  readonly vonagePrivateKeyPath: string | null;
}): string => {
  if (env.vonagePrivateKey && env.vonagePrivateKey.trim().length > 0) {
    const inline = normalizePemPrivateKey(env.vonagePrivateKey);
    if (!inline) {
      throw new VonageVerifyError(
        'VONAGE_INVALID_KEY',
        503,
        'VONAGE_PRIVATE_KEY is not a valid PEM private key',
      );
    }
    return inline;
  }
  if (env.vonagePrivateKeyPath && env.vonagePrivateKeyPath.trim().length > 0) {
    let raw: string;
    let fd: number | undefined;
    try {
      // Operator-configured key path only (never HTTP input): reject NUL bytes, restrict to
      // `.key`/`.pem` filenames, verify canonical directory containment, and open/fstat/read via
      // a single file descriptor (eliminates TOCTOU and enforces the <= 16 KiB ceiling).
      const candidate = env.vonagePrivateKeyPath.trim();
      if (candidate.includes('\0')) {
        throw new Error('invalid key path');
      }
      const resolvedPath = resolve(candidate);
      const safeDir = resolve(dirname(resolvedPath));
      const safeFile = basename(resolvedPath);
      if (!/^[A-Za-z0-9._-]+\.(?:key|pem)$/i.test(safeFile)) {
        throw new Error('invalid key filename');
      }
      const target = resolve(safeDir, safeFile);
      const prefix = safeDir.endsWith(sep) ? safeDir : `${safeDir}${sep}`;
      if (!target.startsWith(prefix)) {
        throw new Error('path escapes key directory');
      }
      fd = openSync(target, 'r');
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PEM_BYTES) {
        throw new Error('invalid key file');
      }
      const buffer = Buffer.alloc(stat.size);
      const bytesRead = readSync(fd, buffer, 0, stat.size, 0);
      raw = buffer.subarray(0, bytesRead).toString('utf8');
    } catch {
      throw new VonageVerifyError(
        'VONAGE_INVALID_KEY',
        503,
        'Could not read Vonage private key file',
      );
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // ignore close errors on already-failed reads
        }
      }
    }
    const parsed = normalizePemPrivateKey(raw);
    if (!parsed) {
      throw new VonageVerifyError(
        'VONAGE_INVALID_KEY',
        503,
        'Vonage private key file does not contain a valid PEM private key',
      );
    }
    return parsed;
  }
  throw new VonageVerifyError(
    'VONAGE_UNCONFIGURED',
    503,
    'Vonage Verify v2 credentials are not configured',
  );
};

/** Enforces a hard upper bound on upstream Vonage HTTP latency and always clears its timer. */
const withTimeout = async <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const httpStatusOf = (err: unknown): number | null => {
  if (typeof err !== 'object' || err === null) return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === 'number') return rec.status;
  if (typeof rec.statusCode === 'number') return rec.statusCode;
  const response = rec.response;
  if (typeof response === 'object' && response !== null) {
    const s = (response as Record<string, unknown>).status;
    if (typeof s === 'number') return s;
  }
  return null;
};

const providerDetailOf = (err: unknown): string => {
  if (typeof err === 'object' && err === null) return 'Upstream verification provider error';
  if (typeof err === 'object' && err !== null) {
    const response = (err as Record<string, unknown>).response;
    if (typeof response === 'object' && response !== null) {
      const data = (response as Record<string, unknown>).data;
      if (typeof data === 'object' && data !== null) {
        const detail =
          (data as Record<string, unknown>).detail ?? (data as Record<string, unknown>).title;
        if (typeof detail === 'string' && detail.length > 0) return redactString(detail);
      }
    }
  }
  if (err instanceof Error && err.message.length > 0) return redactString(err.message);
  return 'Upstream verification provider error';
};

/** Validates Vonage `request_id` format before interpolating into `/v2/verify/{request_id}` paths. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export interface CreateVonageVerifyOptions {
  readonly applicationId: string;
  readonly privateKey: string;
  readonly sendTimeoutMs?: number;
  readonly checkTimeoutMs?: number;
  readonly cancelTimeoutMs?: number;
  readonly createSdk?: (creds: { applicationId: string; privateKey: string }) => RawVerify2Sdk;
}

export const createVonageVerifyClient = (
  options: CreateVonageVerifyOptions,
): VonageVerifyClient => {
  const applicationId = options.applicationId.trim();
  if (!applicationId) {
    throw new VonageVerifyError(
      'VONAGE_UNCONFIGURED',
      503,
      'Vonage application ID is not configured',
    );
  }
  const privateKey = normalizePemPrivateKey(options.privateKey);
  if (!privateKey) {
    throw new VonageVerifyError(
      'VONAGE_INVALID_KEY',
      503,
      'Vonage private key is not a valid PEM private key',
    );
  }
  const sendTimeoutMs = options.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const cancelTimeoutMs = options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS;

  // Uses Vonage Application RS256 JWT auth (recommended over legacy Basic auth for Verify v2).
  const sdk: RawVerify2Sdk = options.createSdk
    ? options.createSdk({ applicationId, privateKey })
    : (new Vonage({ applicationId, privateKey }).verify2 as unknown as RawVerify2Sdk);

  return {
    // Delivery step: POST https://api.nexmo.com/v2/verify (Email channel, 6-digit PIN).
    sendEmailOtp: async (input) => {
      try {
        const res = await withTimeout(
          sdk.newRequest({
            brand: input.brand.trim().slice(0, 18),
            codeLength: 6,
            channelTimeout: input.channelTimeoutSeconds ?? VONAGE_CHANNEL_TIMEOUT_SECONDS,
            ...(input.clientRef ? { clientRef: input.clientRef.slice(0, 40) } : {}),
            workflow: [{ channel: Channels.EMAIL, to: input.toEmail.trim() }],
          }),
          sendTimeoutMs,
          'Vonage Verify v2 newRequest',
        );
        const requestId = res?.requestId?.trim() ?? '';
        if (!REQUEST_ID_PATTERN.test(requestId)) {
          throw new VonageVerifyError(
            'VONAGE_UNAVAILABLE',
            503,
            'Vonage Verify v2 returned an invalid request identifier',
          );
        }
        return { requestId };
      } catch (err) {
        if (err instanceof VonageVerifyError) throw err;
        const status = httpStatusOf(err);
        if (status === 429) {
          throw new VonageVerifyError(
            'VONAGE_RATE_LIMITED',
            429,
            'Too many verification emails requested; wait a moment and try again',
          );
        }
        if (status === 422 || status === 400) {
          throw new VonageVerifyError(
            'VONAGE_REJECTED',
            422,
            `Vonage Verify v2 rejected the verification request: ${providerDetailOf(err)}`,
          );
        }
        throw new VonageVerifyError(
          'VONAGE_UNAVAILABLE',
          503,
          `Vonage Verify v2 delivery unavailable: ${providerDetailOf(err)}`,
        );
      }
    },

    // Verification step: POST https://api.nexmo.com/v2/verify/{request_id} with user's 6-digit code.
    checkCode: async (requestId, code) => {
      if (!REQUEST_ID_PATTERN.test(requestId)) {
        return { status: 'expired_or_max_attempts' };
      }
      try {
        const status = await withTimeout(
          sdk.checkCode(requestId, code),
          checkTimeoutMs,
          'Vonage Verify v2 checkCode',
        );
        return status === 'completed' ? { status: 'verified' } : { status: 'invalid_code' };
      } catch (err) {
        const status = httpStatusOf(err);
        if (status === 400) return { status: 'invalid_code' };
        if (status === 404 || status === 410) return { status: 'expired_or_max_attempts' };
        if (status === 409) return { status: 'conflict' };
        if (status === 429) return { status: 'rate_limited' };
        throw new VonageVerifyError(
          'VONAGE_UNAVAILABLE',
          503,
          `Vonage Verify v2 check unavailable: ${providerDetailOf(err)}`,
        );
      }
    },

    // Active revocation: DELETE https://api.nexmo.com/v2/verify/{request_id} on resend/mismatch/max attempts.
    cancel: async (requestId) => {
      if (!REQUEST_ID_PATTERN.test(requestId)) return false;
      try {
        return await withTimeout(sdk.cancel(requestId), cancelTimeoutMs, 'Vonage Verify v2 cancel');
      } catch {
        return false;
      }
    },
  };
};

/**
 * Lazily instantiates and caches the Vonage Verify v2 client on first use so offline/local demo
 * runs (`VONAGE_2FA_ENABLED=false`) never read disk keys or initialize external SDK clients.
 */
export const createLazyVonageVerifyClient = (env: Env): VonageVerifyClient => {
  let cached: VonageVerifyClient | null = null;
  const get = (): VonageVerifyClient => {
    if (cached) return cached;
    if (!env.vonageApplicationId) {
      throw new VonageVerifyError(
        'VONAGE_UNCONFIGURED',
        503,
        'VONAGE_APPLICATION_ID is not configured',
      );
    }
    const privateKey = loadVonagePrivateKey(env);
    cached = createVonageVerifyClient({
      applicationId: env.vonageApplicationId,
      privateKey,
    });
    return cached;
  };
  return {
    sendEmailOtp: (input) => get().sendEmailOtp(input),
    checkCode: (requestId, code) => get().checkCode(requestId, code),
    cancel: (requestId) => get().cancel(requestId),
  };
};

/**
 * Resolves the outbound email recipient for a staff account:
 * - In non-production (`!env.isProduction`), `VONAGE_2FA_TO_EMAIL` overrides the destination so
 *   seeded `@arbio-demo.test` accounts can be tested live against a real/temporary inbox.
 * - In production, overrides are blocked by `loadEnv()`, and reserved RFC 2606/6761 domains
 *   (`.test`, `.example`, `.invalid`, `.localhost`) are rejected fail-closed with 422.
 */
export const resolveVonageRecipientEmail = (userEmail: string, env: Env): string => {
  const candidate = (!env.isProduction && env.vonage2faToEmail ? env.vonage2faToEmail : userEmail)
    .trim()
    .toLowerCase();
  const at = candidate.lastIndexOf('@');
  if (at <= 0 || at === candidate.length - 1) {
    throw new VonageVerifyError(
      'UNROUTABLE_RECIPIENT',
      422,
      'Account does not have a valid email address for 2FA delivery',
    );
  }
  const domain = candidate.slice(at + 1);
  if (
    RESERVED_EMAIL_TLDS.some((tld) => domain === tld.slice(1) || domain.endsWith(tld)) ||
    !domain.includes('.')
  ) {
    throw new VonageVerifyError(
      'UNROUTABLE_RECIPIENT',
      422,
      'Staff account uses a non-routable demo domain; configure VONAGE_2FA_TO_EMAIL in non-production or use a real staff email',
    );
  }
  return candidate;
};

/** Privacy-preserving display mask (`lena.hartmann@arbio.com` → `l***n@a***o.com`). */
export const maskEmail = (email: string): string => {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at >= trimmed.length - 1) return '***';
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const maskPart = (part: string): string => {
    if (part.length <= 1) return `${part}***`;
    if (part.length === 2) return `${part[0]}***`;
    return `${part[0]}***${part[part.length - 1]}`;
  };
  const maskedDomain =
    dot > 0 ? `${maskPart(domain.slice(0, dot))}${domain.slice(dot)}` : maskPart(domain);
  return `${maskPart(local)}@${maskedDomain}`;
};

export const hmacSha256Hex = (secret: string, payload: string): string =>
  createHmac('sha256', secret).update(payload, 'utf8').digest('hex');

export const sha256Hex = (payload: string): string =>
  createHash('sha256').update(payload, 'utf8').digest('hex');

/** Constant-time UTF-8 string comparison (prevents timing side-channels on MAC/hash checks). */
export const timingSafeStringEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

export interface StepUpGrantClaims {
  readonly sessionId: string;
  readonly userId: string;
  readonly verifiedAtMs: number;
  readonly expiresAtMs: number;
}

/** Mints an HMAC-SHA256 signed step-up token bound to `(sessionId, userId, verifiedAt, expiresAt)`. */
export const signStepUpGrant = (secret: string, claims: StepUpGrantClaims): string => {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = hmacSha256Hex(secret, `vonage-step-up.v1.${payload}`);
  return `${payload}.${sig}`;
};

/** Verifies signature (constant-time), session/user binding, and expiry on a step-up grant cookie. */
export const verifyStepUpGrant = (
  secret: string,
  token: string,
  expected: { readonly sessionId: string; readonly userId: string; readonly nowMs: number },
): StepUpGrantClaims | null => {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = hmacSha256Hex(secret, `vonage-step-up.v1.${payload}`);
  if (!timingSafeStringEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as Partial<StepUpGrantClaims>;
    if (
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.verifiedAtMs !== 'number' ||
      typeof parsed.expiresAtMs !== 'number'
    ) {
      return null;
    }
    if (parsed.sessionId !== expected.sessionId || parsed.userId !== expected.userId) return null;
    if (parsed.expiresAtMs <= expected.nowMs) return null;
    return {
      sessionId: parsed.sessionId,
      userId: parsed.userId,
      verifiedAtMs: parsed.verifiedAtMs,
      expiresAtMs: parsed.expiresAtMs,
    };
  } catch {
    return null;
  }
};
