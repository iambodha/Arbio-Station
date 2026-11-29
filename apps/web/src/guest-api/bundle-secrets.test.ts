import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from 'vite';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pack = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(join(root, 'arbio_data/data', `${name}.json`), 'utf8'));

type Secret = { kind: 'code' | 'password' | 'email'; value: string };

/** Same short contextual window as W1's importer, without importing API internals. */
function embeddedCodes(text: string): Secret[] {
  const found: Secret[] = [];
  for (const keyword of text.matchAll(/(?<![\p{L}])(?:t(?:ü|ue)rcode|zugangscode|abholcode|tastencode|passcode|code|pin)(?![\p{L}])/giu)) {
    const index = keyword.index ?? 0;
    const beforeKeyword = text.slice(text.lastIndexOf('\n', index - 1) + 1, index);
    if (/(?:post|zip|postal|area|error|fehler|discount|coupon|rabatt)[\s-]*$/iu.test(beforeKeyword)) continue;
    const after = text.slice(index + keyword[0].length).split('\n')[0]!.slice(0, 60);
    for (const token of after.matchAll(/(?<![\p{L}\p{N}]|\p{N}[.,:/-])(\p{N}{4,8})(?![\p{L}\p{N}]|[.,:/-]\p{N})/gu)) {
      const between = after.slice(0, token.index);
      if (/[.!?]\s/u.test(between) || between.trim().split(/\s+/u).filter(Boolean).length > 4) break;
      if (/^(?:19|20)\d{2}$/u.test(token[1]!) && /(?:since|seit|in|im|from|bis|until|year|jahr|november|december)\s*$/iu.test(between)) continue;
      found.push({ kind: 'code', value: token[1]! });
      break;
    }
  }
  return found;
}

function secretsIn(value: unknown, path: string[] = []): Secret[] {
  if (typeof value === 'string') return embeddedCodes(value);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const next = [...path, key];
    const kind: Secret['kind'] | null = key === 'password' ? 'password' :
      key === 'defaultCode' || (key === 'code' && path.includes('accessCodes')) ? 'code' :
      key.toLowerCase().includes('email') && path.includes('guest') ? 'email' : null;
    return kind && typeof child === 'string' && child.length > 0
      ? [{ kind, value: child }]
      : secretsIn(child, next);
  });
}

async function textFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? textFiles(path) : [await readFile(path, 'utf8')];
  }))).flat();
}

describe('production guest bundle disclosure boundary', () => {
  it('does not ship dataset access codes, Wi-Fi passwords or guest emails', async () => {
    const secrets = (await Promise.all(
      ['units', 'properties', 'smart_locks', 'reservations', 'knowledge', 'conversations', 'emails', 'cleaning_and_repairs', 'situations'].map(pack),
    )).flatMap((data) => secretsIn(data));
    for (const kind of ['code', 'password', 'email'] as const) {
      expect(secrets.filter((secret) => secret.kind === kind).length, `fixture count for ${kind}`).toBeGreaterThan(0);
    }
    const values = [...new Set(secrets.map((secret) => secret.value))];
    const outDir = await mkdtemp(join(tmpdir(), 'arbio-guest-bundle-'));
    try {
      await build({ configFile: join(root, 'apps/web/vite.config.ts'), logLevel: 'silent', build: { outDir, emptyOutDir: true } });
      const output = await textFiles(outDir);
      // Only report a count: secret fixture values must never enter test diagnostics.
      const leaked = values.filter((value) => output.some((text) => text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1))));
      expect(leaked.length, 'number of dataset secrets found in production output').toBe(0);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
