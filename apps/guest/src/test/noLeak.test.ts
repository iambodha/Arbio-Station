/**
 * No fake data and no reference data in the guest app (docs/product/ARCHITECTURE.md §1, §4):
 * - product source never imports arbio_data, JSON data or test doubles, and has no mock/seed/demo code;
 * - the production build contains no record of arbio_data and no chunk over the size limit.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const APP = resolve(import.meta.dirname, '../..');
const SRC = join(APP, 'src');
const DATA = resolve(APP, '../../arbio_data/data');

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const isTest = (p: string) => /\.test\.tsx?$/.test(p) || p.includes(`${join('src', 'test')}`);
const product = walk(SRC).filter((p) => /\.(tsx?|css)$/.test(p) && !isTest(p));

describe('guest product source', () => {
  it('never imports arbio_data, JSON data or test doubles', () => {
    for (const f of product) {
      const src = readFileSync(f, 'utf8');
      const imports = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
      for (const i of imports) {
        expect(i, relative(APP, f)).not.toMatch(/arbio_data|\.json$|\/test\//);
      }
    }
  });

  it('has no mock, seed or demo code', () => {
    for (const f of [...product, join(APP, 'index.html'), join(APP, 'vite.config.ts')]) {
      expect(readFileSync(f, 'utf8'), relative(APP, f)).not.toMatch(/mock|seed|demo|DemoTag|DEMO_/i);
    }
  });
});

/** Every id and e-mail address in the reference data: none may appear in the browser build. */
function fingerprints(): string[] {
  const out = new Set<string>();
  for (const f of readdirSync(DATA).filter((n) => n.endsWith('.json'))) {
    const text = readFileSync(join(DATA, f), 'utf8');
    for (const m of text.matchAll(/\b[a-z]{3}-[0-9a-f]{12}\b/g)) out.add(m[0]);
    for (const m of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)) out.add(m[0]);
  }
  return [...out];
}

describe('guest production build', () => {
  it('contains no arbio_data record and no chunk over 250 kB', { timeout: 180_000 }, async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'guest-build-'));
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production'; // vitest sets 'test', which would bundle React's development build
    try {
      // The config's guest-bundle-guard fails the build on an arbio_data import or an oversized chunk.
      await build({ configFile: join(APP, 'vite.config.ts'), mode: 'production', logLevel: 'silent', build: { outDir, emptyOutDir: true } });
      const files = walk(outDir).filter((p) => /\.(js|css|html)$/.test(p));
      expect(files.length).toBeGreaterThan(3);
      const bundle = files.map((p) => readFileSync(p, 'utf8')).join('\n');
      const marks = fingerprints();
      expect(marks.length).toBeGreaterThan(50);
      const leaked = marks.filter((m) => bundle.includes(m));
      expect(leaked).toEqual([]);
      for (const p of files.filter((f) => f.endsWith('.js'))) expect(statSync(p).size, relative(outDir, p)).toBeLessThanOrEqual(250 * 1024);
    } finally {
      process.env.NODE_ENV = nodeEnv;
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
