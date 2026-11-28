import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * A thin route handler: `fn` parses (http/validate.ts), calls the module service and returns
 * the body; `handle` sends it as JSON with `status`, or leaves the response alone when `fn`
 * already wrote it (204, SSE, a page). Rejections are forwarded to the error handler
 * (Express 5 does this for any async handler too; this keeps it explicit and typed).
 */
export const handle =
  <T>(
    fn: (req: Request, res: Response) => T | Promise<T>,
    status: number | ((value: T) => number) = 200,
  ): RequestHandler =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const value = await fn(req, res);
      if (res.headersSent || value === undefined) return;
      res.status(typeof status === 'function' ? status(value) : status).json(value);
    } catch (error) {
      next(error);
    }
  };
