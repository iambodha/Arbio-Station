import { describe, expect, it } from 'vitest';
import { QueryCache } from './cache';

describe('guest query cache', () => {
  it('shares in-flight reads and retains stale data on refresh failure', async () => {
    const cache = new QueryCache();
    let calls = 0;
    let finish!: (value: string) => void;
    cache.register('case:one', () => { calls++; return new Promise<string>((resolve) => { finish = resolve; }); });
    const first = cache.fetch('case:one');
    const second = cache.fetch('case:one');
    expect(calls).toBe(1);
    finish('guest-safe case');
    await Promise.all([first, second]);
    cache.register('case:one', async () => { throw new Error('offline'); });
    await cache.fetch('case:one');
    expect(cache.get('case:one')).toMatchObject({ data: 'guest-safe case', loading: false });
    expect(cache.get('case:one').error).toBeInstanceOf(Error);
    expect(cache.get('case:missing').data).toBeUndefined();
  });

  it('ignores a previous guest response that arrives after access changes', async () => {
    const cache = new QueryCache();
    let finish!: (value: string) => void;
    cache.register('stay', () => new Promise<string>((resolve) => { finish = resolve; }));
    const oldRead = cache.fetch('stay');
    cache.clear();
    cache.register('stay', async () => 'new guest');
    await cache.fetch('stay');
    finish('old guest');
    await oldRead;
    expect(cache.get('stay').data).toBe('new guest');
  });
});
