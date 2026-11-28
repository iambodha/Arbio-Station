import { describe, expect, it } from 'vitest';
import { parseCitations } from './citations';

describe('parseCitations', () => {
  it('turns known ids into cites and leaves unknown ones literal', () => {
    expect(parseCitations('a [E1] b [E9]', new Set(['E1']))).toEqual([
      { kind: 'text', text: 'a ' }, { kind: 'cite', id: 'E1' }, { kind: 'text', text: ' b [E9]' },
    ]);
  });
  it('returns one text part without citations', () => {
    expect(parseCitations('plain', new Set(['E1']))).toEqual([{ kind: 'text', text: 'plain' }]);
  });
  it('handles adjacent cites', () => {
    expect(parseCitations('[E1][E2]', new Set(['E1', 'E2']))).toEqual([{ kind: 'cite', id: 'E1' }, { kind: 'cite', id: 'E2' }]);
  });
});
