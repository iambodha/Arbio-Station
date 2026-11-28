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
}

export const DEFAULT_BODY_LIMITS: BodyLimits = {
  defaultBytes: 64 * 1024,
  authBytes: 8 * 1024,
  intakeBytes: 256 * 1024,
};

const tooLarge = (): Response => {
  throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
};

/** Request size limits by path prefix → 413 PAYLOAD_TOO_LARGE (checks the real stream too). */
export const requestSizeLimit = (limits: BodyLimits): MiddlewareHandler<AppEnv> => {
  const byDefault = bodyLimit({ maxSize: limits.defaultBytes, onError: tooLarge });
  const forAuth = bodyLimit({ maxSize: limits.authBytes, onError: tooLarge });
  const forIntake = bodyLimit({ maxSize: limits.intakeBytes, onError: tooLarge });
  return async (c, next) => {
    const path = c.req.path;
    const handler = path.startsWith('/auth/')
      ? forAuth
      : path.startsWith('/intake/')
        ? forIntake
        : byDefault;
    return handler(c, next);
  };
};
