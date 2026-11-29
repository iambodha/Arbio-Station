import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '@arbio-station/api-client';
import { errorIssues, onUnauthorized, sessionAwareFetch } from './api';
import { apiUrl, voiceSocketUrl } from './config';

describe('session-aware fetch', () => {
  it('any 401 signs the app out, except the sign-in steps themselves', async () => {
    const lost = vi.fn();
    const off = onUnauthorized(lost);
    const f = sessionAwareFetch(async () => new Response('', { status: 401 }));
    await f('/api/tickets');
    expect(lost).toHaveBeenCalledTimes(1);
    await f('/api/auth/sign-in/email');
    await f('/api/auth/two-factor/verify-totp');
    await f('/api/enrollment/tok/verify');
    expect(lost).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('error issues (close blockers)', () => {
  it('reads strings and objects from the error envelope', () => {
    const e = new ApiClientError(409, 'INVALID_TRANSITION', 'blocked', {
      error: { code: 'INVALID_TRANSITION', message: 'blocked', issues: ['Open subticket sub-1', { code: 'pending_action', message: 'Refund not executed' }, { code: 'x' }] },
    });
    expect(errorIssues(e)).toEqual(['Open subticket sub-1', 'Refund not executed', 'x']);
    expect(errorIssues(new Error('x'))).toEqual([]);
  });
});

describe('one origin config', () => {
  it('defaults to /api and /voice', () => {
    expect(apiUrl('/attachments/a1')).toBe('/api/attachments/a1');
    expect(apiUrl('/api/attachments/a1')).toBe('/api/attachments/a1');
    expect(voiceSocketUrl('/api/sessions/s1/socket', 'https://station.arbio.com/ops/live/c1')).toBe('wss://station.arbio.com/voice/api/sessions/s1/socket');
    expect(voiceSocketUrl('/api/sessions/s1/socket', 'http://localhost:4000/ops/')).toBe('ws://localhost:4000/voice/api/sessions/s1/socket');
  });
});
