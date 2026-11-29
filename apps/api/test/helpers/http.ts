import type { AddressInfo } from 'node:net';
import type { Express } from 'express';

/** Sends a request to the in-process server; `path` is relative (like Hono's app.request). */
export type RequestFn = (path: string, init?: RequestInit) => Promise<Response>;

export interface Served {
  readonly request: RequestFn;
  readonly baseUrl: string;
  close(): Promise<void>;
}

/**
 * Serves an Express app on 127.0.0.1:<random> (app.listen(0)) and talks to it with fetch, so
 * tests see real HTTP (headers, cookies, streaming, socket peer address) and keep working with
 * standard `Response` objects. Redirects are not followed.
 */
export const serve = async (app: Express): Promise<Served> => {
  const server = await new Promise<ReturnType<Express['listen']>>((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (error?: Error) => (error ? reject(error) : resolve(s)));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    request: (path, init = {}) => fetch(`${baseUrl}${path}`, { redirect: 'manual', ...init }),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** A request body sent as a chunked stream (no Content-Length), e.g. to test body limits. */
export const streamedBody = (text: string): Pick<RequestInit, 'body'> & { duplex: 'half' } => ({
  body: new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  }),
  duplex: 'half',
});
