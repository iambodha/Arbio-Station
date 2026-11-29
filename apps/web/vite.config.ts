import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Vibbodh's server only accepts origin :5173 and Host :5173/:3001, so rewrite both on HTTP and WS proxy requests,
// but only when the request really comes from this dev server's own page (blocks cross-site hijacking).
const ORIGIN = 'http://localhost:5173';
const OWN = new Set(['http://localhost:5174', 'http://127.0.0.1:5174', 'http://localhost:5173', 'http://127.0.0.1:5173']);
const rewrite = (r: { setHeader(k: string, v: string): void }, req: { headers: { origin?: string } }) => {
  if (req.headers.origin && OWN.has(req.headers.origin)) { r.setHeader('origin', ORIGIN); r.setHeader('host', 'localhost:5173'); }
};

/** Builds dev server proxy entries when explicit backend env URLs are empty (same-origin dev mode). */
export function buildDevProxy(env: Record<string, string | undefined> = {}): Record<string, ProxyOptions> {
  const hasApiUrl = Boolean(env.VITE_API_URL?.trim());
  const hasVoiceUrl = Boolean(env.VITE_VOICE_URL?.trim());
  const hasWsUrl = Boolean(env.VITE_WS_URL?.trim() || env.VITE_VOICE_WS_URL?.trim());
  const configureVoice: NonNullable<ProxyOptions['configure']> = (proxy) => {
    proxy.on('proxyReq', (r, req) => rewrite(r, req));
    proxy.on('proxyReqWs', (r, req) => rewrite(r, req));
  };
  const voiceHttpProxy: ProxyOptions = {
    target: 'http://localhost:3001',
    changeOrigin: false,
    ws: true,
    configure: configureVoice,
  };
  return {
    ...(!hasApiUrl ? { '/v1': { target: 'http://localhost:8787', changeOrigin: true } } : {}),
    ...(!hasVoiceUrl
      ? {
          '/api/sessions': voiceHttpProxy,
          '/api/health': voiceHttpProxy,
          '/api': voiceHttpProxy,
        }
      : {}),
    ...(!hasWsUrl
      ? {
          '/ws': {
            target: 'ws://localhost:3001',
            changeOrigin: false,
            ws: true,
            configure: configureVoice,
          },
        }
      : {}),
  };
}

// Dev-only: writes staff case Markdown to <repo>/docs/cases/<reservationId>/<caseId>.md. This writes files, so ids are
// validated strictly (no dots or slashes can match) and the resolved path must stay under docs/cases.
const RESERVATION_ID = /^[a-z]{3}-[0-9a-f]{12}$/;
const CASE_ID = /^[A-Za-z0-9][\w-]{0,79}$/; // seeds use 'tkt-anna-heating', new cases 'tkt-new-<n>-<ms>'
function caseMarkdownWriter(): Plugin {
  const root = resolve(import.meta.dirname, '../../docs/cases');
  return {
    name: 'case-markdown-writer',
    configureServer(server) {
      server.middlewares.use('/guest-api/cases', (req, res, next) => {
        const m = /^\/([^/]+)\/markdown\/?$/.exec(req.url?.split('?')[0] ?? '');
        if (req.method !== 'POST' || !m) return next();
        const fail = (code: number) => { res.statusCode = code; res.end(); };
        // Fixed allowlists (never derived from the request): blocks cross-site forms and DNS rebinding.
        const hosts = ['localhost:5174', '127.0.0.1:5174'];
        const origin = req.headers.origin;
        if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '') || !origin || !OWN.has(origin) || !hosts.includes(req.headers.host ?? '')) return fail(403);
        let caseId: string;
        try { caseId = decodeURIComponent(m[1]!); } catch { return fail(400); }
        if (!CASE_ID.test(caseId)) return fail(400);
        let body = '', done = false;
        req.on('data', c => { if (done) return; body += c; if (body.length > 1_000_000) { done = true; fail(413); req.destroy(); } });
        req.on('end', () => {
          if (done) return;
          try {
            const { reservationId, markdown } = JSON.parse(body) as { reservationId?: unknown; markdown?: unknown };
            if (typeof reservationId !== 'string' || !RESERVATION_ID.test(reservationId) || typeof markdown !== 'string') return fail(400);
            const file = resolve(root, reservationId, `${caseId}.md`);
            if (!file.startsWith(root + sep)) return fail(400);
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, markdown);
            res.statusCode = 204; res.end();
          } catch { fail(400); }
        });
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '');
  return {
    root: import.meta.dirname,
    plugins: [react(), tailwindcss(), caseMarkdownWriter()],
    resolve: {
      conditions: ['source', 'module', 'browser', 'development|production'],
      alias: {
        '@arbio-station/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)),
        '@arbio-station/voice-contracts': fileURLToPath(new URL('../voice/packages/contracts/src/index.ts', import.meta.url)),
        // The tickets barrel includes a node-only data loader; stub its node imports for the browser.
        'node:fs/promises': fileURLToPath(new URL('./src/shims/node-fs-promises.ts', import.meta.url)),
        'node:path': fileURLToPath(new URL('./src/shims/node-path.ts', import.meta.url)),
      }
    },
    server: {
      host: '127.0.0.1',
      port: 5174,
      strictPort: true,
      proxy: buildDevProxy(env),
    },
    build: { outDir: '../../dist/guest', emptyOutDir: true }
  };
});
