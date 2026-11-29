import type { Request } from 'express';
import { ApiError } from '../errors.js';

/**
 * The request body as read (once, size-limited) by security/body-limit.ts. Handlers read it
 * through these helpers, never from the stream: the HMAC guard needs the exact bytes, Better
 * Auth and Zen read `req.body`, and every reader sees the same text.
 */
const RAW = new WeakMap<Request, string>();

export const setRawBody = (req: Request, text: string): void => {
  RAW.set(req, text);
};

/** The exact request body text ('' when there was none). */
export const rawBodyOf = (req: Request): string => RAW.get(req) ?? '';

/** JSON body, or `empty` when the request has none; 400 BAD_REQUEST if it is not JSON. */
export const jsonBodyOf = (req: Request, empty: unknown = {}): unknown => {
  const text = rawBodyOf(req);
  if (text.trim() === '') return empty;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

/** JSON body, or {} when it is missing or not JSON (the schema then reports what is wrong). */
export const lenientJsonBodyOf = (req: Request): unknown => {
  try {
    return JSON.parse(rawBodyOf(req)) as unknown;
  } catch {
    return {};
  }
};

const isJson = (contentType: string | undefined): boolean =>
  /^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType ?? '');

/**
 * What `req.body` holds after the body was read: parsed JSON for JSON requests (so Zen inspects
 * the values and Better Auth re-serialises them), otherwise the raw text, or undefined if empty.
 */
export const bodyValueOf = (contentType: string | undefined, text: string): unknown => {
  if (text === '') return undefined;
  if (!isJson(contentType)) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};
