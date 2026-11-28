import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Aikido Zen protects the production process', () => {
  it('the entry point imports Zen first (spec Phase 4)', () => {
    const firstCode = read('../src/index.ts')
      .split(/\r?\n/)
      .find((l) => l.trim() !== '' && !l.trim().startsWith('//'));
    expect(firstCode).toBe("import '@aikidosec/firewall';");
  });

  it('production starts on node with the Zen preload (native ESM needs --require; tsx is not protected)', () => {
    const scripts = (JSON.parse(read('../package.json')) as { scripts: Record<string, string> })
      .scripts;
    expect(scripts.start).toMatch(
      /^node --require @aikidosec\/firewall\/instrument .*dist\/index\.js$/,
    );
    expect(scripts.build).toBe('tsc -p tsconfig.build.json');
  });
});
