import { describe, expect, it, vi } from 'vitest';
import { readCreatedLinks, readFragmentToken, rememberCreatedLinks, resolveAccess, stripCredentialsFromUrl, tokenStorageKey } from './auth';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    }
  };
}

describe('capability capture', () => {
  it('captures a fragment token into session storage and never accepts a query token', () => {
    const storage = memoryStorage();
    const token = 'dummy-guest-token-123456';
    const resolution = resolveAccess({
      search: '?session=session-fixture&role=guest&token=query-token-must-not-work',
      hash: `#token=${token}`,
      storage
    });

    expect(resolution.kind).toBe('ready');
    if (resolution.kind === 'ready') expect(resolution.token).toBe(token);
    expect(storage.values.get(tokenStorageKey('session-fixture', 'guest'))).toBe(token);

    const queryOnly = resolveAccess({
      search: '?session=session-fixture&role=human&token=query-token-must-not-work',
      hash: '',
      storage: memoryStorage()
    });
    expect(queryOnly.kind).toBe('invalid');
  });

  it('reuses a stored token for the same session and role only', () => {
    const storage = memoryStorage();
    storage.setItem(tokenStorageKey('session-fixture', 'operator'), 'dummy-operator-token-123456');
    const operator = resolveAccess({ search: '?session=session-fixture&role=operator', hash: '', storage });
    expect(operator.kind).toBe('ready');

    const guest = resolveAccess({ search: '?session=session-fixture&role=guest', hash: '', storage });
    expect(guest.kind).toBe('invalid');
  });

  it('uses creation flow only when no session route exists', () => {
    expect(resolveAccess({ search: '', hash: '', storage: memoryStorage() }).kind).toBe('create');
    expect(resolveAccess({ search: '?role=guest', hash: '', storage: memoryStorage() }).kind).toBe('invalid');
    expect(resolveAccess({ search: '?session=x&role=inspector', hash: '', storage: memoryStorage() }).kind).toBe('invalid');
  });

  it('parses only sufficiently long fragment tokens', () => {
    expect(readFragmentToken('#token=dummy-token-123456')).toBe('dummy-token-123456');
    expect(readFragmentToken('#token=short')).toBeNull();
    expect(readFragmentToken('#other=value')).toBeNull();
  });

  it('strips fragment credentials and query-string tokens from the visible URL', () => {
    const replaceState = vi.fn();
    const fakeWindow = {
      location: new URL('http://127.0.0.1:5173/?session=session-fixture&role=guest&token=query-token#token=dummy-token-123456'),
      history: { replaceState }
    } as unknown as Pick<Window, 'location' | 'history'>;

    stripCredentialsFromUrl(fakeWindow);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?session=session-fixture&role=guest');
  });

  it('rehydrates only structurally valid fragment-token invite links', () => {
    const storage = memoryStorage();
    const links = {
      guest: 'http://127.0.0.1:5173/?session=session-fixture&role=guest#token=dummy-guest-token-123456',
      human: 'http://127.0.0.1:5173/?session=session-fixture&role=human#token=dummy-human-token-123456',
      operator: 'http://127.0.0.1:5173/?session=session-fixture&role=operator#token=dummy-operator-token-123456'
    };
    rememberCreatedLinks(storage, 'session-fixture', links);
    expect(readCreatedLinks(storage, 'session-fixture')).toEqual(links);
    expect(readCreatedLinks(storage, 'other-session')).toBeNull();

    rememberCreatedLinks(storage, 'session-fixture', { ...links, guest: 'http://127.0.0.1:5173/?session=session-fixture&role=guest&token=bad' });
    expect(readCreatedLinks(storage, 'session-fixture')).toBeNull();
  });
});
