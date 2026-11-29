import { describe, expect, it } from 'vitest';
import { signGrant, verifyGrant } from '../grants';
import { CODE_WITHHELD, CodeGuard, guardDeepDroppingCodes, redactCodes, WIFI_WITHHELD } from './codeGuard';
import { detectRequests, guestAskedFor } from './intents';
import { isRetryable } from './api';
import { ApiClientError } from '@arbio-station/api-client';

describe('code guard', () => {
  it('withholds digit runs after a code word in English, German, French and Italian', () => {
    expect(redactCodes('The door code is 4711.')).toBe(`The door code is ${CODE_WITHHELD}.`);
    expect(redactCodes('PIN: 9 8 7 6')).toBe(`PIN: ${CODE_WITHHELD}`);
    expect(redactCodes('Der Zugangscode lautet 123456')).toContain(CODE_WITHHELD);
    expect(redactCodes('Schlüsselbox links, Code 2580')).not.toContain('2580');
    expect(redactCodes('Le digicode est 1984')).not.toContain('1984');
    expect(redactCodes('la boîte à clés : 3321')).not.toContain('3321');
    expect(redactCodes('Il codice della cassetta delle chiavi è 7788')).not.toContain('7788');
    expect(redactCodes('key box 5566')).not.toContain('5566');
  });

  it('leaves ordinary numbers alone (error codes, times, prices, floors)', () => {
    expect(redactCodes('The boiler shows error code 28 or F.28.')).toBe('The boiler shows error code 28 or F.28.');
    expect(redactCodes('Check-out is at 11:00 on floor 3.')).toBe('Check-out is at 11:00 on floor 3.');
    expect(redactCodes('Bus 142 leaves every 10 minutes.')).toBe('Bus 142 leaves every 10 minutes.');
  });

  it('withholds a session\'s known codes anywhere, even spoken digit by digit, and the Wi-Fi password only for storage', () => {
    const guard = new CodeGuard();
    guard.registerCodes('ses_a', ['482913']);
    guard.registerWifiPassword('ses_a', 'sunny-balcony-42');
    expect(guard.forModel('ses_a', 'try 482913 or 4 8 2 9 1 3')).toBe(`try ${CODE_WITHHELD} or ${CODE_WITHHELD}`);
    expect(guard.forModel('ses_a', 'Wi-Fi password sunny-balcony-42')).toContain('sunny-balcony-42');
    expect(guard.forStorage('ses_a', 'Wi-Fi password sunny-balcony-42, door 482913')).toBe(`Wi-Fi password ${WIFI_WITHHELD}, door ${CODE_WITHHELD}`);
    // Another session knows nothing of these.
    expect(guard.forModel('ses_b', 'try 482913')).toBe('try 482913');
    expect(guard.forModel('ses_a', '14829130')).toBe('14829130');
    guard.forget('ses_a');
    expect(guard.forStorage('ses_a', 'sunny-balcony-42')).toBe('sunny-balcony-42');
  });

  it('drops code fields and guards every string in tool data', () => {
    const value = guardDeepDroppingCodes({ code: '1234', nested: [{ codes: ['1'], note: 'door code 9999' }] }, redactCodes);
    expect(value).toEqual({ nested: [{ note: `door code ${CODE_WITHHELD}` }] });
  });
});

describe('stay requests need the guest\'s own words (tightened intent rules)', () => {
  it('does not read a hotel request into "hotel bar" or "near the hotel"', () => {
    expect(guestAskedFor('hotel', ['Is there a hotel bar nearby?'])).toBe(false);
    expect(guestAskedFor('hotel', ['We walked past the Hotel Adlon today'])).toBe(false);
    expect(guestAskedFor('hotel', ['Can you put us in a hotel for tonight? The heating is dead.'])).toBe(true);
    expect(guestAskedFor('hotel', ['I need a hotel'])).toBe(true);
  });

  it('recognises real requests in four languages and nothing in chatter', () => {
    expect(detectRequests('Could we have a late check-out on Sunday?')).toEqual(['late_checkout']);
    expect(detectRequests('Können wir später auschecken?')).toEqual(['late_checkout']);
    expect(detectRequests('Possiamo fare un check-out posticipato?')).toEqual(['late_checkout']);
    expect(detectRequests('Je voudrais prolonger mon séjour')).toEqual(['extension']);
    expect(detectRequests("I'm locked out, the code doesn't work")).toEqual(['backup_access']);
    expect(detectRequests('What is the weather like? Any good coffee nearby?')).toEqual([]);
    expect(detectRequests('The water is cold in the shower')).toEqual([]);
  });
});

describe('staff join grants', () => {
  const secret = 'grant-secret-for-tests-0123456789abcdef';
  const now = Date.parse('2026-11-28T10:00:00Z');
  const claims = { sub: 'stf-1', name: 'Anna', sid: 'ses_abc', cid: 'ses_abc', aud: 'voice-operator', exp: now / 1000 + 600 };

  it('accepts a grant for this session and refuses everything else', () => {
    const good = verifyGrant(signGrant(claims, secret), { sessionId: 'ses_abc', secret, nowMs: now });
    expect(good).toMatchObject({ ok: true, grant: { staffId: 'stf-1', name: 'Anna', sessionId: 'ses_abc' } });
    expect(verifyGrant(signGrant(claims, secret), { sessionId: 'ses_other', secret, nowMs: now })).toEqual({ ok: false, reason: 'wrong_session' });
    expect(verifyGrant(signGrant({ ...claims, aud: 'api' }, secret), { sessionId: 'ses_abc', secret, nowMs: now })).toEqual({ ok: false, reason: 'wrong_audience' });
    expect(verifyGrant(signGrant(claims, secret), { sessionId: 'ses_abc', secret, nowMs: now + 601_000 })).toEqual({ ok: false, reason: 'expired' });
    expect(verifyGrant(signGrant({ ...claims, exp: now / 1000 + 86_400 }, secret), { sessionId: 'ses_abc', secret, nowMs: now })).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyGrant(signGrant(claims, 'other-secret-other-secret-other-secret'), { sessionId: 'ses_abc', secret, nowMs: now })).toEqual({ ok: false, reason: 'bad_signature' });
    const [header, payload] = signGrant(claims, secret).split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${payload}.`;
    expect(verifyGrant(none, { sessionId: 'ses_abc', secret, nowMs: now }).ok).toBe(false);
    expect(verifyGrant(`${header}.${payload}`, { sessionId: 'ses_abc', secret, nowMs: now })).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyGrant(signGrant(claims, secret), { sessionId: 'ses_abc', secret: undefined, nowMs: now })).toEqual({ ok: false, reason: 'not_configured' });
  });
});

describe('intake retry policy', () => {
  it('retries outages and refused auth, never validation or conflicts', () => {
    expect(isRetryable(new ApiClientError(0, 'NETWORK', 'down'))).toBe(true);
    expect(isRetryable(new ApiClientError(0, 'TIMEOUT', 'slow'))).toBe(true);
    expect(isRetryable(new ApiClientError(503, 'UPSTREAM_UNAVAILABLE', ''))).toBe(true);
    expect(isRetryable(new ApiClientError(429, 'RATE_LIMITED', ''))).toBe(true);
    expect(isRetryable(new ApiClientError(401, 'UNAUTHENTICATED', ''))).toBe(true);
    expect(isRetryable(new ApiClientError(422, 'GUEST_CONFIRMATION_REQUIRED', ''))).toBe(false);
    expect(isRetryable(new ApiClientError(400, 'VALIDATION_FAILED', ''))).toBe(false);
    expect(isRetryable(new ApiClientError(409, 'CONFLICT', ''))).toBe(false);
    expect(isRetryable(Object.assign(new Error('bad'), { name: 'ZodError' }))).toBe(false);
  });
});
