import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    conditions: ['source', 'module', 'browser', 'development|production']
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
