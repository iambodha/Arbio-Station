import type { Request } from 'express';

/** The full request path without the query, independent of where a router is mounted. */
export const requestPath = (req: Request): string => {
  const url = req.originalUrl || req.url;
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
};

/** One request header (first value), or undefined. */
export const headerOf = (req: Request, name: string): string | undefined => {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
};

/** Query parameters as a flat record (first value of a repeated key), like URLSearchParams. */
export const queryOf = (req: Request): Record<string, string> => {
  const q = req.originalUrl.indexOf('?');
  const out: Record<string, string> = {};
  if (q === -1) return out;
  for (const [k, v] of new URLSearchParams(req.originalUrl.slice(q + 1))) {
    if (!Object.hasOwn(out, k)) out[k] = v;
  }
  return out;
};

/** A route parameter (Express decodes it), or '' when absent. */
export const paramOf = (req: Request, name: string): string => {
  const value: unknown = (req.params as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
};
