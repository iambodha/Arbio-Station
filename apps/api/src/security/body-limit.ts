import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../context.js';
import { ApiError } from '../errors.js';

export interface BodyLimits {
  /** Default for every route. */
  readonly defaultBytes: number;
  /** Login and 2FA bodies are tiny. */
  readonly authBytes: number;
  /** Signed webhooks from extraction / bots / devices. */
  readonly intakeBytes: number;
  /** Photo and file uploads (raw bodies). */
  readonly uploadBytes: number;
}

/** Upload routes: staff attachments to a ticket, guest photos. */
export const isUploadPath = (method: string, path: string): boolean =>
  method === 'POST' &&
  (path === '/guest/attachments' || /^\/tickets\/[^/]+\/attachments$/.test(path));

export const DEFAULT_BODY_LIMITS: BodyLimits = {
  defaultBytes: 64 * 1024,
  authBytes: 8 * 1024,
  intakeBytes: 256 * 1024,
  uploadBytes: 10 * 1024 * 1024,
};

const tooLarge = (): Response => {
  throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
};

/** Request size limits by path prefix → 413 PAYLOAD_TOO_LARGE (checks the real stream too). */
export const requestSizeLimit = (limits: BodyLimits): MiddlewareHandler<AppEnv> => {
  const byDefault = bodyLimit({ maxSize: limits.defaultBytes, onError: tooLarge });
  const forAuth = bodyLimit({ maxSize: limits.authBytes, onError: tooLarge });
  const forIntake = bodyLimit({ maxSize: limits.intakeBytes, onError: tooLarge });
  const forUpload = bodyLimit({ maxSize: limits.uploadBytes, onError: tooLarge });
  return async (c, next) => {
    const path = c.req.path;
    const handler = isUploadPath(c.req.method, path)
      ? forUpload
      : path.startsWith('/auth/')
        ? forAuth
        : path.startsWith('/intake/')
          ? forIntake
          : byDefault;
    return handler(c, next);
  };
};
