import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: { '@arbio-station/contracts': new URL('../../packages/contracts/src/index.ts', import.meta.url).pathname }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: false,
        ws: true
      }
    }
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    sourcemap: true
  }
});
