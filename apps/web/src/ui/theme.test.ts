import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('theme store', () => {
  it('keeps cycling when localStorage is blocked', async () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    vi.stubGlobal('localStorage', blocked);
    vi.stubGlobal('document', { documentElement: { dataset: {} } });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const { getThemePref, setThemePref } = await import('./theme');
    expect(getThemePref()).toBe('system');
    setThemePref('dark');
    expect(getThemePref()).toBe('dark');
    setThemePref('system');
    expect(getThemePref()).toBe('system');
  });
});
