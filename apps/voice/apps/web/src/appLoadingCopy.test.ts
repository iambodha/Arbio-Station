import { describe, expect, it } from 'vitest';
import { sessionLoadingCopy } from './App';

describe('session loading copy', () => {
  it('uses plain joining language without exposing transport internals', () => {
    const copy = sessionLoadingCopy('connecting');
    const text = `${copy.title} ${copy.body}`;

    expect(copy.title).toBe('Joining the session');
    expect(text).not.toMatch(/websocket|filtered snapshot|authenticating/i);
  });

  it('uses plain reconnecting language when the connection was interrupted', () => {
    const copy = sessionLoadingCopy('reconnecting');
    const text = `${copy.title} ${copy.body}`;

    expect(copy.title).toBe('Reconnecting to the session');
    expect(text).toMatch(/trying to bring you back/i);
    expect(text).not.toMatch(/websocket|filtered snapshot|authenticating/i);
  });
});
