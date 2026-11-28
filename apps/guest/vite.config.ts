import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Vibbodh's server only accepts origin :5173, so rewrite it on HTTP and WS proxy requests.
const ORIGIN = 'http://localhost:5173';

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
          proxy.on('proxyReq', r => r.setHeader('origin', ORIGIN));
          proxy.on('proxyReqWs', r => r.setHeader('origin', ORIGIN));
        }
      }
    }
  },
  build: { outDir: '../../dist/guest', emptyOutDir: true }
});
