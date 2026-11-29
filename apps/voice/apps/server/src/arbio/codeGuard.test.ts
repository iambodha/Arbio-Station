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
});
