// Dev reverse proxy: one origin for the browser (ARCHITECTURE.md §3).
//   /api/*   → API    (prefix stripped)
//   /voice/* → voice  (prefix stripped, WebSocket upgrades passed through)
//   /ops/*   → ops Vite dev server (base /ops/, HMR WebSocket passed through)
//   /*       → guest Vite dev server (HMR WebSocket passed through)
// Plain node:http + node:net, no dependencies. Dev only: production routing is Caddy.
import http from 'node:http';
import net from 'node:net';

/**
 * @typedef {{ name: string, prefix: string, strip: boolean, host: string, port: number }} Route
 * Routes are matched in order; a prefix matches the exact path or `prefix/...`. `/` matches all.
 */

/** Default routing for `pnpm dev`. Ports can be overridden for tests. */
export function defaultRoutes({ api = 8787, voice = 3001, guest = 5174, ops = 5175, host = '127.0.0.1' } = {}) {
  return [
    { name: 'api', prefix: '/api', strip: true, host, port: api },
    { name: 'voice', prefix: '/voice', strip: true, host, port: voice },
    { name: 'ops', prefix: '/ops', strip: false, host, port: ops },
    { name: 'guest', prefix: '/', strip: false, host, port: guest },
  ];
}

/** Returns `{ route, path }` for a request URL, or null. `path` is what the upstream sees. */
export function matchRoute(routes, url) {
  const raw = url || '/';
  const q = raw.search(/[?#]/);
  const pathname = q === -1 ? raw : raw.slice(0, q);
  const rest = q === -1 ? '' : raw.slice(q);
  for (const route of routes) {
    const { prefix } = route;
    const hit = prefix === '/' || pathname === prefix || pathname.startsWith(`${prefix}/`);
    if (!hit) continue;
    if (!route.strip || prefix === '/') return { route, path: pathname + rest };
    const stripped = pathname.slice(prefix.length) || '/';
    return { route, path: stripped + rest };
  }
  return null;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forwardedHeaders(req, route) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP.has(key)) headers[key] = value;
  }
  // The Host header is kept (the apps see the public origin, e.g. localhost:4000).
  headers['x-forwarded-for'] = req.socket.remoteAddress ?? '';
  headers['x-forwarded-proto'] = 'http';
  headers['x-forwarded-host'] = req.headers.host ?? '';
  if (route.strip) headers['x-forwarded-prefix'] = route.prefix;
  return headers;
}

function unavailable(res, route) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({
    error: { code: 'UPSTREAM_UNAVAILABLE', message: `${route.name} is not reachable (is it running?)` },
  });
  res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(body);
}

/**
 * Creates the proxy request handler and upgrade handler.
 * `canonicalHost` (e.g. `localhost:4000`): page loads on 127.0.0.1 / [::1] are redirected to it,
 * so cookies, CORS and Origin checks always see one origin.
 */
export function createDevProxy({ routes, canonicalHost, log = () => {} }) {
  const loopbackAliases = new Set();
  if (canonicalHost) {
    const port = canonicalHost.split(':').pop();
    loopbackAliases.add(`127.0.0.1:${port}`);
    loopbackAliases.add(`[::1]:${port}`);
  }

  const onRequest = (req, res) => {
    const match = matchRoute(routes, req.url);
    if (!match) {
      res.writeHead(404).end();
      return;
    }
    const { route, path } = match;
    if (
      canonicalHost &&
      loopbackAliases.has(req.headers.host ?? '') &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !route.strip
    ) {
      res.writeHead(307, { location: `http://${canonicalHost}${req.url}` }).end();
      return;
    }
    if (route.prefix !== '/' && !route.strip && path === route.prefix) {
      // `/ops` → `/ops/` (the Vite base).
      res.writeHead(308, { location: `${route.prefix}/` }).end();
      return;
    }
    const upstream = http.request({
      host: route.host,
      port: route.port,
      method: req.method,
      path,
      headers: forwardedHeaders(req, route),
    });
    upstream.on('response', (up) => {
      const headers = { ...up.headers };
      for (const key of Object.keys(headers)) if (HOP_BY_HOP.has(key)) delete headers[key];
      res.writeHead(up.statusCode ?? 502, up.statusMessage, headers);
      // Flush immediately for SSE (text/event-stream) and any other streamed body.
      res.flushHeaders();
      up.pipe(res);
    });
    upstream.on('error', (err) => {
      log(`${route.name} ${req.method} ${path}: ${err.code ?? err.message}`);
      unavailable(res, route);
    });
    // Client went away (closed tab, aborted SSE): drop the upstream request too.
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  };

  const onUpgrade = (req, socket, head) => {
    const match = matchRoute(routes, req.url);
    if (!match) {
      socket.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
      return;
    }
    const { route, path } = match;
    const upstream = net.connect(route.port, route.host);
    const fail = (err) => {
      log(`${route.name} upgrade ${path}: ${err?.code ?? err?.message ?? 'closed'}`);
      if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n');
      upstream.destroy();
    };
    upstream.once('error', fail);
    socket.on('error', () => upstream.destroy());
    upstream.once('connect', () => {
      upstream.off('error', fail);
      upstream.on('error', () => socket.destroy());
      const lines = [`${req.method} ${path} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        if (/^x-forwarded-/i.test(key)) continue;
        lines.push(`${key}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`X-Forwarded-For: ${req.socket.remoteAddress ?? ''}`);
      lines.push('X-Forwarded-Proto: http');
      lines.push(`X-Forwarded-Host: ${req.headers.host ?? ''}`);
      if (route.strip) lines.push(`X-Forwarded-Prefix: ${route.prefix}`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  };

  return { onRequest, onUpgrade };
}

/**
 * Starts the proxy on `port` for each of `hosts` (default 127.0.0.1 and ::1, so `localhost`
 * works whichever address the browser resolves). Resolves with `{ close, servers }`.
 */
export async function listenDevProxy({ port, hosts = ['127.0.0.1', '::1'], routes, canonicalHost, log }) {
  const { onRequest, onUpgrade } = createDevProxy({ routes, canonicalHost, log });
  const servers = [];
  // Upgraded sockets are no longer tracked by the http server; close them ourselves.
  const upgraded = new Set();
  for (const [i, host] of hosts.entries()) {
    const server = http.createServer(onRequest);
    server.on('upgrade', (req, socket, head) => {
      upgraded.add(socket);
      socket.once('close', () => upgraded.delete(socket));
      onUpgrade(req, socket, head);
    });
    // Long-lived SSE and WebSocket connections are expected; do not time them out.
    server.requestTimeout = 0;
    server.headersTimeout = 60_000;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      servers.push(server);
    } catch (err) {
      // The first host is required; the others (IPv6) are best effort.
      if (i === 0) throw err;
    }
  }
  const close = () => {
    for (const socket of upgraded) socket.destroy();
    return Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections?.();
          }),
      ),
    );
  };
  return { close, servers, port: servers[0]?.address().port };
}
