import type { RequestHandler } from 'express';
import { ApiError } from '../errors.js';
import { bodyValueOf, setRawBody } from '../http/body.js';
import { headerOf, requestPath } from '../http/request.js';

export interface BodyLimits {
  /** Default for every route. */
  readonly defaultBytes: number;
  /** Login and 2FA bodies are tiny. */
  readonly authBytes: number;
  /** Signed webhooks from extraction / bots / devices. */
  readonly intakeBytes: number;
}

export const DEFAULT_BODY_LIMITS: BodyLimits = {
  defaultBytes: 64 * 1024,
  authBytes: 8 * 1024,
  intakeBytes: 256 * 1024,
};

const tooLarge = () => new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');

const limitFor = (limits: BodyLimits, path: string): number =>
  path.startsWith('/auth/') || path.startsWith('/v1/auth/')
    ? limits.authBytes
    : path.startsWith('/intake/') || path.startsWith('/v1/intake/')
      ? limits.intakeBytes
      : limits.defaultBytes;

/**
 * Request size limits by path prefix → 413 PAYLOAD_TOO_LARGE. A declared Content-Length over the
 * limit is refused before reading; otherwise the stream is counted while it is read (chunked
 * bodies too). The body is read once here and kept for every later reader (http/body.ts): the
 * exact text for the HMAC guard, `req.body` for Better Auth and Zen.
 */
export const requestSizeLimit =
  (limits: BodyLimits): RequestHandler =>
  (req, res, next) => {
    const max = limitFor(limits, requestPath(req));
    const declared = headerOf(req, 'content-length');
    if (declared !== undefined && headerOf(req, 'transfer-encoding') === undefined) {
      if (Number.parseInt(declared, 10) > max) {
        res.setHeader('Connection', 'close');
        req.resume();
        next(tooLarge());
        return;
      }
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', finish);
      if (error) {
        next(error);
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      setRawBody(req, text);
      req.body = bodyValueOf(headerOf(req, 'content-type'), text);
      next();
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        // Stop buffering; the rest is discarded and the connection closed after the 413.
        res.setHeader('Connection', 'close');
        req.resume();
        finish(tooLarge());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish();
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', finish);
  };
