import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Vibbodh's server only accepts origin :5173, so rewrite it on HTTP and WS proxy requests,
// but only when the request really comes from this dev server's own page (blocks cross-site hijacking).
const ORIGIN = 'http://localhost:5173';
const OWN = new Set(['http://localhost:5174', 'http://127.0.0.1:5174']);
const rewrite = (r: { setHeader(k: string, v: string): void }, req: { headers: { origin?: string } }) => {
  if (req.headers.origin && OWN.has(req.headers.origin)) r.setHeader('origin', ORIGIN);
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@arbio-station/contracts': new URL('../../packages/contracts/src/index.ts', import.meta.url).pathname }
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: false,
        ws: true,
        configure: proxy => {
          proxy.on('proxyReq', (r, req) => rewrite(r, req));
          proxy.on('proxyReqWs', (r, req) => rewrite(r, req));
        }
      }
    }
  },
  build: { outDir: '../../dist/guest', emptyOutDir: true }
});
