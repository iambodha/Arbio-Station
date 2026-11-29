import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  importArbioPack,
  PACK_FILE_NAMES,
  PackPathError,
  resolvePackFile,
} from '../../src/data/import/index.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { TEST_CIPHER } from './fixture.js';

const root = mkdtempSync(join(tmpdir(), 'arbio-pack-path-'));
const outside = join(root, 'outside');
mkdirSync(outside);
writeFileSync(join(outside, 'secret.json'), '{"door":"1234"}');

/** File symlinks need a privilege on Windows (EPERM without developer mode); junctions do not. */
const fileSymlinksAllowed = (() => {
  try {
    symlinkSync(join(outside, 'secret.json'), join(root, 'probe.json'), 'file');
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw e;
  }
})();

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('pack file containment follows symlinks (Aikido path traversal)', () => {
  it('rejects a name that is lexically inside but whose real path is outside (directory link)', async () => {
    const pack = join(root, 'pack-dirlink');
    mkdirSync(pack);
    symlinkSync(outside, join(pack, 'escape'), 'junction');
    await expect(resolvePackFile(pack, join('escape', 'secret.json'))).rejects.toThrow(
      PackPathError,
    );
  });

  it('uses the real data directory: a linked pack directory still resolves its own files', async () => {
    const linked = join(root, 'pack-linked');
    symlinkSync(DEFAULT_DATA_DIR, linked, 'junction');
    for (const name of PACK_FILE_NAMES) {
      expect(await resolvePackFile(linked, name)).toBe(
        await resolvePackFile(DEFAULT_DATA_DIR, name),
      );
    }
  });

  it('still applies the lexical check before touching the file system', async () => {
    await expect(resolvePackFile(DEFAULT_DATA_DIR, '../README.md')).rejects.toThrow(PackPathError);
  });

  it.skipIf(!fileSymlinksAllowed)(
    'refuses to import a pack whose file is a symlink pointing outside the data directory',
    async () => {
      const pack = join(root, 'pack-filelink');
      mkdirSync(pack);
      for (const name of PACK_FILE_NAMES) {
        if (name !== 'units.json') copyFileSync(join(DEFAULT_DATA_DIR, name), join(pack, name));
      }
      copyFileSync(join(DEFAULT_DATA_DIR, 'units.json'), join(outside, 'units.json'));
      symlinkSync(join(outside, 'units.json'), join(pack, 'units.json'), 'file');
      await expect(resolvePackFile(pack, 'units.json')).rejects.toThrow(PackPathError);
      // Rejected while reading files, before the database is used.
      await expect(
        importArbioPack(undefined as never, { dataDir: pack, cipher: TEST_CIPHER }),
      ).rejects.toThrow(PackPathError);
    },
  );
});
