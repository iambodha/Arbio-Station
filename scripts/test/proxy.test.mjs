// Dev proxy against stub upstreams (ports 58000–58099). Run: pnpm test:scripts
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { defaultRoutes, listenDevProxy, matchRoute } from '../lib/proxy.mjs';

const PROXY = 58010;
const UP = { api: 58011, voice: 58012, guest: 58013, ops: 58014 };
const DEAD = 58019; // nothing listens here

/** A stub upstream: echoes what it received, streams SSE on /stream, upgrades /ws. */
function stub(name) {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: ready\ndata: {}\n\n');
      return; // keep open
    }
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream': name });
      res.end(JSON.stringify({ name, method: req.method, url: req.url, headers: req.headers, body }));
    });
  });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nx-upstream: ${name}\r\nx-path: ${req.url}\r\n\r\n`,
    );
    socket.on('data', (d) => socket.write(`${name}:${d}`));
  });
  server.destroyUpgraded = () => {
    for (const socket of sockets) socket.destroy();
  };
  return server;
}

const request = (path, { method = 'GET', headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PROXY, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => {
        data += c;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

describe('matchRoute', () => {
  const routes = defaultRoutes(UP);
  it('strips /api and /voice and keeps /ops and /', () => {
    assert.deepEqual(
      [
        '/api/tickets?x=1',
        '/api',
        '/voice/api/sessions',
        '/ops/',
        '/ops/assets/a.js',
        '/s/res-1',
        '/apiary',
      ].map((u) => {
        const m = matchRoute(routes, u);
        return `${m.route.name} ${m.path}`;
      }),
      [
        'api /tickets?x=1',
        'api /',
        'voice /api/sessions',
        'ops /ops/',
        'ops /ops/assets/a.js',
        'guest /s/res-1',
        'guest /apiary',
      ],
    );
  });
});

describe('dev proxy', () => {
  const servers = [];
  let proxy;
  before(async () => {
    for (const [name, port] of Object.entries(UP)) {
      const s = stub(name);
      await new Promise((r) => s.listen(port, '127.0.0.1', r));
      servers.push(s);
    }
    const routes = defaultRoutes(UP);
    routes.splice(1, 0, { name: 'dead', prefix: '/dead', strip: true, host: '127.0.0.1', port: DEAD });
    proxy = await listenDevProxy({
      port: PROXY,
      hosts: ['127.0.0.1'],
      routes,
      canonicalHost: `localhost:${PROXY}`,
    });
  });
  after(async () => {
    await proxy.close();
    for (const s of servers) {
      s.destroyUpgraded();
      s.closeAllConnections();
      await new Promise((r) => s.close(r));
    }
  });

  it('routes /api with the prefix stripped and forwards method, body and Host', async () => {
    const res = await request('/api/tickets?limit=5', {
      method: 'POST',
      headers: { host: `localhost:${PROXY}`, 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    assert.equal(res.status, 200);
    const echo = JSON.parse(res.body);
    assert.equal(echo.name, 'api');
    assert.equal(echo.url, '/tickets?limit=5');
    assert.equal(echo.method, 'POST');
    assert.equal(echo.body, '{"a":1}');
    assert.equal(echo.headers.host, `localhost:${PROXY}`);
    assert.equal(echo.headers['x-forwarded-prefix'], '/api');
    assert.equal(echo.headers['x-forwarded-proto'], 'http');
  });

  it('routes /voice, /ops/ and / to their upstreams', async () => {
    const host = { host: `localhost:${PROXY}` };
    const voice = JSON.parse((await request('/voice/api/health', { headers: host })).body);
    assert.deepEqual([voice.name, voice.url], ['voice', '/api/health']);
    const ops = JSON.parse((await request('/ops/tickets', { headers: host })).body);
    assert.deepEqual([ops.name, ops.url], ['ops', '/ops/tickets']);
    const guest = JSON.parse((await request('/s/res-1', { headers: host })).body);
    assert.deepEqual([guest.name, guest.url], ['guest', '/s/res-1']);
  });

  it('redirects /ops to /ops/ and 127.0.0.1 page loads to localhost', async () => {
    const ops = await request('/ops', { headers: { host: `localhost:${PROXY}` } });
    assert.equal(ops.status, 308);
    assert.equal(ops.headers.location, '/ops/');
    const loop = await request('/s/res-1', { headers: { host: `127.0.0.1:${PROXY}` } });
    assert.equal(loop.status, 307);
    assert.equal(loop.headers.location, `http://localhost:${PROXY}/s/res-1`);
  });

  it('answers 502 with a JSON error when an upstream is down', async () => {
    const res = await request('/dead/x', { headers: { host: `localhost:${PROXY}` } });
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).error.code, 'UPSTREAM_UNAVAILABLE');
  });

  it('streams SSE without buffering', async () => {
    const first = await new Promise((resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port: PROXY, path: '/api/stream', headers: { host: `localhost:${PROXY}` } },
        (res) => {
          res.once('data', (chunk) => {
            resolve({ type: res.headers['content-type'], chunk: String(chunk) });
            req.destroy();
          });
        },
      );
      req.on('error', (e) => (e.code === 'ECONNRESET' ? undefined : reject(e)));
    });
    assert.equal(first.type, 'text/event-stream');
    assert.match(first.chunk, /event: ready/);
  });

  for (const [prefix, name, path] of [
    ['/voice/ws/sessions/abc?token=t', 'voice', '/ws/sessions/abc?token=t'],
    ['/ops/', 'ops', '/ops/'],
    ['/', 'guest', '/'],
  ]) {
    it(`passes WebSocket upgrades through for ${prefix}`, async () => {
      const result = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: PROXY,
          path: prefix,
          headers: {
            host: `localhost:${PROXY}`,
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': '13',
            'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          },
        });
        req.on('upgrade', (res, socket) => {
          socket.once('data', (d) => {
            resolve({ status: res.statusCode, upstream: res.headers['x-upstream'], path: res.headers['x-path'], echo: String(d) });
            socket.destroy();
          });
          socket.write('ping');
        });
        req.on('response', (res) => reject(new Error(`no upgrade: ${res.statusCode}`)));
        req.on('error', reject);
        req.end();
      });
      assert.deepEqual(result, { status: 101, upstream: name, path, echo: `${name}:ping` });
    });
  }
});
