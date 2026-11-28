import { describe, expect, it } from 'vitest';
import { can, createCapabilityToken, hashToken, parseBearer, roleForToken } from './capabilities';

describe('capability tokens', () => {
  it('are high-entropy, url-safe and unique', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => createCapabilityToken()));
    expect(tokens.size).toBe(500);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('derives role only from a matching token digest', () => {
    const guest = createCapabilityToken();
    const human = createCapabilityToken();
    const operator = createCapabilityToken();
    const hashes = { guest: hashToken(guest), human: hashToken(human), operator: hashToken(operator) };
    expect(roleForToken(hashes, guest)).toBe('guest');
    expect(roleForToken(hashes, human)).toBe('human');
    expect(roleForToken(hashes, operator)).toBe('operator');
    expect(roleForToken(hashes, createCapabilityToken())).toBeNull();
    expect(roleForToken(hashes, hashes.operator)).toBeNull();
    expect(roleForToken(hashes, 'operator')).toBeNull();
    expect(roleForToken(hashes, undefined)).toBeNull();
  });

  it('parses only strict bearer headers', () => {
    const token = createCapabilityToken();
    expect(parseBearer(`Bearer ${token}`)).toBe(token);
    expect(parseBearer(`bearer ${token}`)).toBeNull();
    expect(parseBearer(`Bearer ${token} extra`)).toBeNull();
    expect(parseBearer(`Basic ${token}`)).toBeNull();
    expect(parseBearer(undefined)).toBeNull();
  });

  it('keeps private capabilities away from guests', () => {
    expect(can('guest', 'viewGuidance')).toBe(false);
    expect(can('guest', 'export')).toBe(false);
    expect(can('guest', 'mutateDocuments')).toBe(false);
    expect(can('guest', 'changeMode')).toBe(false);
    expect(can('human', 'changeMode')).toBe(false);
    expect(can('human', 'mutateDocuments')).toBe(false);
    expect(can('operator', 'changeMode')).toBe(true);
    expect(can('operator', 'signal')).toBe(false);
    expect(can('operator', 'sendAudio')).toBe(false);
  });
});
