import { describe, expect, it } from 'vitest';
import { createStore } from './store';

const fake = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe('createStore', () => {
  it('round-trips through storage and resets to seed', () => {
    const s = fake();
    const a = createStore('arbio.t', () => ({ n: 1 }), s);
    expect(a.get()).toEqual({ n: 1 });
    a.set({ n: 2 });
    expect(createStore('arbio.t', () => ({ n: 1 }), s).get()).toEqual({ n: 2 });
    a.reset();
    expect(a.get()).toEqual({ n: 1 });
    expect(createStore('arbio.t', () => ({ n: 1 }), s).get()).toEqual({ n: 1 });
  });
  it('works without any storage (node)', () => {
    const a = createStore('arbio.x', () => [1]);
    a.set([1, 2]);
    expect(a.get()).toEqual([1, 2]);
  });
  it('ignores corrupt storage', () => {
    const s = fake(); s.setItem('arbio.c', '{nope');
    expect(createStore('arbio.c', () => 5, s).get()).toBe(5);
  });
});
