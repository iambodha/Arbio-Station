import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getAuth, initAuth } from '../auth/session';
import { guestRequest, REQUEST_TIMEOUT_MS } from './http';

afterEach(() => { vi.unstubAllGlobals(); initAuth(null); });

describe('guest contract transport', () => {
  it('raises REQUEST_TIMEOUT_MS to 45s for live LLM turns', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(45_000);
  });

  it('uses the exact requested case path and refuses requests without access', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ caseId: 'cas_aaaaaaaa01' }), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    initAuth(null);
    await expect(guestRequest('getGuestCase', z.object({ caseId: z.string() }), { params: { caseId: 'cas_aaaaaaaa01' } })).rejects.toMatchObject({ type: 'no_token' });
    expect(fetcher).not.toHaveBeenCalled();
    initAuth('synthetic-guest-token-for-tests');
    await guestRequest('getGuestCase', z.object({ caseId: z.string() }), { params: { caseId: 'cas_aaaaaaaa01' } });
    expect(fetcher.mock.calls[0]?.[0]).toMatch(/\/v1\/guest\/cases\/cas_aaaaaaaa01$/);
    expect(fetcher.mock.calls[0]?.[1]?.credentials).toBe('omit');
  });

  it('a late refusal for an old token cannot end a new guest session', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { finish = resolve; }));
    initAuth('old-synthetic-guest-token');
    const pending = guestRequest('getGuestStay', z.unknown());
    initAuth('new-synthetic-guest-token');
    finish(new Response(JSON.stringify({ type: 'guest_token_invalid' }), { status: 401 }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(getAuth().token).toBe('new-synthetic-guest-token');
  });
});
