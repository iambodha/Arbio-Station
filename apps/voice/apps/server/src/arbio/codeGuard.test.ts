import { describe, expect, it } from 'vitest';
import { redactCodes, registerKnownCodes } from './codeGuard';

describe('spoken access-code guard', () => {
  it('withholds known codes even when spaced or spoken without a code keyword', () => {
    registerKnownCodes(['482913']); // Synthetic regression value.
    for (const text of ['Use 482913', 'Use 4 8 2 9 1 3', 'Use four eight two nine one three']) {
      expect(redactCodes(text)).toBe('Use [code withheld]');
    }
  });
  it('withholds unknown spelled digits after a code keyword', () => {
    expect(redactCodes('Your PIN is nine eight seven six')).toBe('Your PIN is [code withheld]');
  });
  it('withholds default fixture keybox codes 2580 and 1938 even without a code keyword', () => {
    expect(redactCodes('Set the wheels to 1938 and open the cover')).toBe('Set the wheels to [code withheld] and open the cover');
    expect(redactCodes('Try 2580 on the bike room box')).toBe('Try [code withheld] on the bike room box');
  });
});
