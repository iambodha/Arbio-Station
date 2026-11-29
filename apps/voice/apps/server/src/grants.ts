/**
 * Staff join grants (CONTRACTS.md §3): `POST /conversations/:id/join` on the API returns an HS256
 * JWT `{ sub: staffId, name, sid: voiceSessionId, cid, aud: 'voice-operator', exp ≤ 10 min }`
 * signed with `VOICE_GRANT_SECRET`. The voice server exchanges it for tokens of that one session.
 * No grant, no operator token: there is no other way in.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface VerifiedGrant {
  staffId: string;
  name: string;
  sessionId: string;
  conversationId: string | null;
  expiresAt: Date;
}

export type GrantFailure = 'malformed' | 'bad_signature' | 'wrong_audience' | 'wrong_session' | 'expired' | 'not_configured';

/** Grants may live at most this long (the API issues ≤ 10 min); a longer one is refused. */
const MAX_GRANT_LIFETIME_S = 15 * 60;
const CLOCK_SKEW_S = 30;

const b64urlJson = (segment: string): unknown => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

export function verifyGrant(
  grant: string,
  expected: { sessionId: string; secret: string | undefined; nowMs?: number }
): { ok: true; grant: VerifiedGrant } | { ok: false; reason: GrantFailure } {
  if (!expected.secret) return { ok: false, reason: 'not_configured' };
  const parts = grant.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return { ok: false, reason: 'malformed' };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  let header: unknown;
  let payload: unknown;
  try {
    header = b64urlJson(headerPart);
    payload = b64urlJson(payloadPart);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!header || typeof header !== 'object' || (header as { alg?: unknown }).alg !== 'HS256') return { ok: false, reason: 'malformed' };
  const expectedSig = createHmac('sha256', expected.secret).update(`${headerPart}.${payloadPart}`).digest();
  const givenSig = Buffer.from(signaturePart, 'base64url');
  if (givenSig.length !== expectedSig.length || !timingSafeEqual(givenSig, expectedSig)) return { ok: false, reason: 'bad_signature' };
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'malformed' };
  const claims = payload as Record<string, unknown>;
  const aud = claims.aud;
  if (!(aud === 'voice-operator' || (Array.isArray(aud) && aud.includes('voice-operator')))) return { ok: false, reason: 'wrong_audience' };
  if (claims.sid !== expected.sessionId) return { ok: false, reason: 'wrong_session' };
  const nowS = Math.floor((expected.nowMs ?? Date.now()) / 1000);
  const exp = claims.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= nowS) return { ok: false, reason: 'expired' };
  if (exp - nowS > MAX_GRANT_LIFETIME_S + CLOCK_SKEW_S) return { ok: false, reason: 'malformed' };
  if (typeof claims.nbf === 'number' && claims.nbf > nowS + CLOCK_SKEW_S) return { ok: false, reason: 'expired' };
  const staffId = typeof claims.sub === 'string' ? claims.sub.trim() : '';
  if (!staffId || staffId.length > 120) return { ok: false, reason: 'malformed' };
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) : '';
  return {
    ok: true,
    grant: {
      staffId,
      name: name || 'Arbio staff',
      sessionId: expected.sessionId,
      conversationId: typeof claims.cid === 'string' ? claims.cid.slice(0, 200) : null,
      expiresAt: new Date(exp * 1000),
    },
  };
}

/** Test helper and the reference for the API's signer: HS256 over base64url JSON. */
export function signGrant(claims: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}
