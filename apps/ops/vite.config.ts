import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: import.meta.dirname,
  base: '/ops/',
  plugins: [react(), tailwindcss()],
  resolve: {
    conditions: ['source', 'module', 'browser', 'development|production'],
    alias: {
      // The tickets barrel includes a node-only data loader; stub its node imports for the browser.
      'node:fs/promises': fileURLToPath(new URL('./src/shims/node-fs-promises.ts', import.meta.url)),
      'node:path': fileURLToPath(new URL('./src/shims/node-path.ts', import.meta.url)),
    },
  },
  server: { host: '127.0.0.1', port: 5175, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true },
});
