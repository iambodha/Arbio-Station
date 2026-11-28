import type { Response } from 'express';

type WriteHead = Response['writeHead'];

/**
 * Runs `fn` right before the response headers are written (Express has no "after next()"
 * phase like Hono): no-store, Vary and friends are decided once the handler set its own.
 * Each hook runs once; the last registered runs first (the order of Hono's after-next code).
 */
export const onHeaders = (res: Response, fn: () => void): void => {
  const original = res.writeHead as WriteHead;
  let fired = false;
  res.writeHead = function writeHead(this: Response, ...args: Parameters<WriteHead>) {
    if (!fired) {
      fired = true;
      // A writeHead(status, headers) call carries headers too: apply them first so `fn` sees them.
      const headers = args.find((a, i) => i > 0 && typeof a === 'object' && a !== null);
      if (headers && !Array.isArray(headers)) {
        for (const [k, v] of Object.entries(headers)) {
          if (v !== undefined) this.setHeader(k, v as string | number | readonly string[]);
        }
        args = args.filter((a) => a !== headers) as Parameters<WriteHead>;
      }
      fn();
    }
    return original.apply(this, args);
  } as WriteHead;
};
