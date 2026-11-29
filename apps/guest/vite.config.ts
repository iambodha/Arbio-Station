import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** No chunk may be larger than this (minified bytes). */
export const MAX_CHUNK_BYTES = 250 * 1024;

/**
 * Build guard: Arbio's reference data (arbio_data/) stays on the server, behind the API. The build
 * fails if anything in the browser bundle imports it, or if a chunk grows past MAX_CHUNK_BYTES.
 */
export function guestBundleGuard(): Plugin {
  return {
    name: 'guest-bundle-guard',
    apply: 'build',
    load(id) {
      if (/[\\/]arbio_data[\\/]/.test(id)) this.error(`arbio_data must never reach the browser bundle (imported: ${id})`);
      return null;
    },
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk' && file.code.length > MAX_CHUNK_BYTES)
          this.error(`chunk ${file.fileName} is ${Math.round(file.code.length / 1024)} kB (limit ${MAX_CHUNK_BYTES / 1024} kB)`);
      }
    },
  };
}

const env = process.env;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss(), guestBundleGuard()],
  resolve: {
    conditions: ['source', 'module', 'browser', 'development|production'],
    // The tickets barrel (pulled in by api-client) includes a node-only data loader that the guest
    // app never calls; stub its node imports so dev mode (no tree-shaking) loads in the browser.
    alias: {
      'node:fs/promises': fileURLToPath(new URL('./src/shims/node-fs-promises.ts', import.meta.url)),
      'node:path': fileURLToPath(new URL('./src/shims/node-path.ts', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    // Standalone dev only: the one-origin dev proxy (pnpm dev, :4000) normally sits in front. Plain
    // prefix-stripping forwards, no header rewriting.
    proxy: {
      '/api': { target: env.GUEST_DEV_API_TARGET ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') },
      '/voice': { target: env.GUEST_DEV_VOICE_TARGET ?? 'http://127.0.0.1:3001', ws: true, rewrite: (p) => p.replace(/^\/voice/, '') },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: MAX_CHUNK_BYTES / 1024,
    rolldownOptions: {
      treeshake: {
        // api-client's intake client (server-only) imports the case core's Zod schemas. The guest app
        // only uses the guest client and types, so the core is side-effect free here and drops out.
        moduleSideEffects: (id: string) => !/[\\/]packages[\\/]tickets[\\/]/.test(id),
      },
      output: {
        // Long-lived vendor chunks, each well under the limit, so screens stay small and cacheable.
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            { name: 'router', test: /[\\/]node_modules[\\/](react-router|cookie|set-cookie-parser)[\\/]/, priority: 2 },
            { name: 'zod', test: /[\\/]node_modules[\\/]zod[\\/]/, priority: 2 },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
});
