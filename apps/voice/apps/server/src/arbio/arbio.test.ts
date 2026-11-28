import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hmacSha256Hex } from '@arbio-station/api-client';
import { GuestCaseInputSchema, IntentSchema } from '@arbio-station/tickets';
import type { CaseIntakePayload } from '@arbio-station/voice-contracts';
import { describe, expect, it } from 'vitest';
import { createArbioBridge, requestGuestToken, speakableStatus, toGuestCaseInput, voiceTitle } from './bridge.ts';
import { containsKnownCode, redactCodes, redactCodesDeep, registerCodesFromSmartLocks } from './codeGuard.ts';
import { backupAccessReply, detectIntentKinds } from './intents.ts';
import { confirmPhoneCaller, linkPhoneCall } from './phone.ts';
import { confirmCaller, matchCaller, normalisePhone, type PackReservation } from './reservations.ts';
import { createV2TOrchestrator } from '../v2t.ts';

const SECRET = 'test-secret-not-real';
const BASE = 'http://api.test';
const NOW = Date.parse('2026-11-28T10:00:00+01:00');
const RSV = 'rsv-0123456789ab';

interface Call { url: string; init: RequestInit; body: unknown }
function fakeFetch(respond: (url: string, body: unknown) => unknown = () => ({ ticketId: 'cas-1', duplicate: false, proposalIds: [] })) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, init: init ?? {}, body });
    return new Response(JSON.stringify(respond(url, body)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

async function expectSigned(call: Call): Promise<void> {
  const h = call.init.headers as Record<string, string>;
  const ts = h['x-arbio-timestamp'];
  expect(ts).toBe(String(Math.floor(NOW / 1000)));
  expect(h['x-arbio-signature']).toBe(`sha256=${await hmacSha256Hex(SECRET, `${ts}.${call.init.body as string}`)}`);
}

function payload(overrides: Partial<CaseIntakePayload['case']> = {}): CaseIntakePayload {
  return {
    idempotencyKey: 'idem-1',
    case: {
      id: 'case-1', createdAt: '2026-11-28T09:40:00.000Z', updatedAt: '2026-11-28T09:41:00.000Z',
      channel: 'voice', reporter: 'guest', language: 'en', unitId: 'unt-a80ad179fd0b', reservationId: RSV,
      city: 'Berlin', sessionId: 'sess-1', summary: 'The shower is cold. Boiler shows F.28.',
      category: 'heating-hot-water', scope: 'unit',
      urgency: { level: 'P1', baseLevel: 'P2', modifiers: ['vulnerable-guest', 'cold-season'], reason: 'cold' },
      guestImpact: 'partial-use', sentiment: 'frustrated', resolvability: 'needs-technician',
      facts: [{ key: 'errorCode', value: 'F.28', source: 'guest-said' }], attemptedSteps: ['reset boiler'],
      photos: [], openQuestions: [], proposedActions: [], status: 'open', ticketIds: [],
      ...overrides,
    } as CaseIntakePayload['case'],
    subTicketDrafts: [], conflictWarnings: [], needsHumanTriage: false,
  } as CaseIntakePayload;
}

describe('intake mapping (voice → core GuestCaseInput / Intent)', () => {
  it('builds a short staff title without ids, redaction markers or filler', () => {
    const summary = 'Guest the guest, currently staying in unit unt-6afae923ccc8 until November 29, [code], has reported a clogged sink. Water drains slowly.';
    expect(voiceTitle('water-leak', undefined, summary)).toBe('Water: clogged sink');
    expect(voiceTitle('appliance', 'washing-machine', summary)).toBe('Appliance: washing machine');
    expect(voiceTitle('other', undefined, 'Nothing to extract here')).toBe('Guest report (voice report)');
    const input = toGuestCaseInput(payload({ summary, category: 'water-leak' }), { conversationId: 's', extractionId: 'e', reservationId: RSV });
    expect(input?.title).toBe('Water: clogged sink');
    expect(input?.summary).not.toMatch(/unt-|\[code\]|Guest the guest/);
  });

  it('maps a triage extraction to a schema-valid GuestCaseInput', () => {
    const input = toGuestCaseInput(payload(), { conversationId: 'sess-1', extractionId: 'ext-1', reservationId: RSV });
    const parsed = GuestCaseInputSchema.parse(input);
    expect(parsed).toMatchObject({
      category: 'heating_hot_water', suggestedPriority: 'high', conversationId: 'sess-1',
      extractionId: 'ext-1', vulnerableGuests: true, reservationId: RSV,
    });
  });

  it('skips when there is no core reservation id', () => {
    expect(toGuestCaseInput(payload({ reservationId: 'demo-res' }), { conversationId: 's', extractionId: 'e', reservationId: null })).toBeNull();
  });

  it('sends signed guest-case + intents, stable conversationId, unique extraction/intent ids', async () => {
    const f = fakeFetch();
    const bridge = createArbioBridge({ baseUrl: BASE, secret: SECRET, fetch: f.fetch, now: () => NOW });
    bridge.setLink('sess-1', { reservationId: RSV, verification: 'verified', method: 'guest_token' }, 'guest-token-not-real-0000');
    await bridge.sendGuestCase('sess-1', payload());
    // An identical re-extraction is not re-sent (it would only add a duplicate inbox card)…
    expect(await bridge.sendGuestCase('sess-1', payload())).toBeNull();
    // …a changed one (here: higher urgency) is.
    await bridge.sendGuestCase('sess-1', payload({ urgency: { level: 'P0', baseLevel: 'P2', modifiers: [], reason: 'worse' } }));
    await bridge.sendIntent('sess-1', 'guest_reports_still_broken', { details: { text: 'still broken' } });
    await bridge.sendIntent('sess-1', 'guest_requests_late_checkout');
    expect(f.calls.map((c) => c.url)).toEqual([
      `${BASE}/intake/guest-case`, `${BASE}/intake/guest-case`, `${BASE}/intake/intent`, `${BASE}/intake/intent`,
    ]);
    for (const c of f.calls) await expectSigned(c);
    const [g1, g2, i1, i2] = f.calls.map((c) => c.body as Record<string, unknown>);
    expect(GuestCaseInputSchema.parse(g1).conversationId).toBe('sess-1');
    expect(g1?.['extractionId']).not.toBe(g2?.['extractionId']);
    const intent = IntentSchema.parse(i1);
    expect(intent).toMatchObject({ botId: 'bipo', channel: 'voice', kind: 'guest_reports_still_broken', intentId: 'bipo-sess-1-1' });
    expect(IntentSchema.parse(i2).intentId).toBe('bipo-sess-1-2');
    // Never actions or fields the strict schema forbids.
    for (const b of [i1, i2]) for (const k of ['tier', 'approved', 'amount', 'team', 'action']) expect(b).not.toHaveProperty(k);
  });

  it('refuses backup-access intents for unverified (phone-matched) conversations', async () => {
    const f = fakeFetch();
    const bridge = createArbioBridge({ baseUrl: BASE, secret: SECRET, fetch: f.fetch, now: () => NOW });
    bridge.setLink('p1', { reservationId: RSV, verification: 'unverified', method: 'phone_match_unconfirmed' });
    expect(await bridge.sendIntent('p1', 'guest_needs_backup_access')).toBeNull();
    expect(await bridge.sendIntent('p1', 'guest_reports_problem', { details: { text: 'no heating' } })).not.toBeNull();
    expect(f.calls).toHaveLength(1);
    expect(await bridge.status('p1')).toBeNull();
  });

  it('detects guest statements as intents', () => {
    expect(detectIntentKinds("It's still not working")).toContain('guest_reports_still_broken');
    expect(detectIntentKinds('We are locked out, the keypad code does not work')).toContain('guest_needs_backup_access');
    expect(detectIntentKinds('Could we get a late checkout?')).toEqual(['guest_requests_late_checkout']);
    expect(detectIntentKinds('Where is the supermarket?')).toEqual([]);
  });
});

describe('reservation matching', () => {
  const reservations: PackReservation[] = [
    { resourceId: RSV, externalId: '95122249', channelReservationId: '5182418608', arrivalDate: '2026-11-27', departureDate: '2026-11-30', guest: { phone: '+44 7700 900 890', lastName: 'Hartley' } },
    { resourceId: 'rsv-bbbbbbbbbbbb', arrivalDate: '2026-06-12', departureDate: '2026-06-15', guest: { phone: '+49 30 1234567', lastName: 'Old' } },
  ];

  it('normalises phone numbers to E.164', () => {
    expect(normalisePhone('0044 7700 900-890')).toBe('+447700900890');
    expect(normalisePhone('+44 (7700) 900 890')).toBe('+447700900890');
    expect(normalisePhone('hello')).toBeNull();
  });

  it('a number match is unverified and only for current reservations', () => {
    expect(matchCaller(reservations, '0044 7700 900 890', '2026-11-28')).toEqual({ reservationId: RSV, verification: 'unverified', method: 'phone_match_unconfirmed' });
    expect(matchCaller(reservations, '+49 30 1234567', '2026-11-28').verification).toBe('none');
    expect(matchCaller(reservations, '+49 999 0000000', '2026-11-28').reservationId).toBeNull();
  });

  it('booking reference or arrival date + surname verifies; anything else does not', () => {
    const link = matchCaller(reservations, '+447700900890', '2026-11-28');
    expect(confirmCaller(reservations, link, { bookingReference: '5182 4186 08' }).verification).toBe('verified');
    expect(confirmCaller(reservations, link, { bookingReference: '95122249' }).verification).toBe('verified');
    expect(confirmCaller(reservations, link, { arrivalDate: '2026-11-27', surname: 'hartley' }).verification).toBe('verified');
    expect(confirmCaller(reservations, link, { arrivalDate: '2026-11-27', surname: 'Smith' }).verification).toBe('unverified');
    expect(confirmCaller(reservations, link, { bookingReference: '0000' }).verification).toBe('unverified');
  });

  it('phone promotion obtains a guest token via signed POST /intake/guest-token, then reads status', async () => {
    const f = fakeFetch((url) =>
      url.endsWith('/intake/guest-token')
        ? { token: 'guest-token-not-real-1111', expiresAt: '2026-11-29T10:00:00Z' }
        : { reservationId: RSV, backupCodeReady: true, tickets: [{ reservationId: RSV, language: 'en', status: 'in_progress', headline: 'A technician is on the way.', nextStep: 'They will ring the bell.', timeWindow: { until: '2026-11-28T15:00:00+01:00', text: 'by 15:00' }, tips: [], updatedAt: '2026-11-28T10:00:00+01:00' }] },
    );
    const bridge = createArbioBridge({ baseUrl: BASE, secret: SECRET, fetch: f.fetch, now: () => NOW });
    linkPhoneCall(bridge, reservations, 'call-1', '+44 7700 900 890', '2026-11-28');
    expect(bridge.isVerified('call-1')).toBe(false);
    expect(await confirmPhoneCaller(bridge, reservations, 'call-1', { bookingReference: '5182418608' })).toBe(true);
    const tokenCall = f.calls[0];
    if (!tokenCall) throw new Error('no call');
    expect(tokenCall.body).toEqual({ reservationId: RSV, verification: 'phone_booking_ref_confirmed' });
    await expectSigned(tokenCall);
    const st = await bridge.status('call-1');
    expect(st && speakableStatus(st)).toEqual({ lines: ['A technician is on the way. They will ring the bell. by 15:00'], backupCodeReady: true });
    const statusHeaders = f.calls[1]?.init.headers as Record<string, string>;
    expect(statusHeaders['authorization']).toBe('Bearer guest-token-not-real-1111');
  });

  it('requestGuestToken signs the exact body', async () => {
    const f = fakeFetch(() => ({ token: 't', expiresAt: 'x' }));
    await requestGuestToken({ baseUrl: BASE, secret: SECRET, fetch: f.fetch, now: () => NOW }, RSV);
    await expectSigned(f.calls[0] as Call);
  });
});

describe('no backup/access code in LLM context, transcripts, traces or logs', () => {
  const smartLocks = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../../fixtures/arbio_data/smart_locks.json', import.meta.url)), 'utf8'),
  ) as { accessCodes: { code: string; reservationResourceId: string }[] };
  const codes = [...new Set(smartLocks.accessCodes.map((c) => c.code))];
  registerCodesFromSmartLocks(smartLocks);
  const hasCode = (text: string) => codes.some((c) => text.includes(c));

  it('redacts every pack code from text and deep values', () => {
    for (const code of codes) {
      expect(redactCodes(`The door code is ${code}, please use it.`)).not.toContain(code);
      expect(JSON.stringify(redactCodesDeep({ a: [`pin ${code}`], code }))).not.toContain(code);
    }
    expect(redactCodes('Your keybox code: 4 7 1 1')).not.toMatch(/4 7 1 1/);
    expect(containsKnownCode('nothing here')).toBe(false);
    expect(backupAccessReply(true)).not.toMatch(/\d{4,}/);
  });

  it('voice tool results (LLM context), traces and warnings never contain a code', async () => {
    const logs: string[] = [];
    const v2t = createV2TOrchestrator({ allowLiveTriage: false, autoTriageEnabled: false, warn: (m) => logs.push(m) });
    const reservationIds = [...new Set(smartLocks.accessCodes.map((c) => c.reservationResourceId))];
    const produced: string[] = [];
    for (const reservationId of reservationIds) {
      const stay = v2t.arbioOps.getStayStatus({ reservationId }, 'staff');
      if (!stay) continue;
      for (const name of ['get_stay_status', 'get_ticket_status', 'get_unit_context'] as const) {
        const result = await v2t.executeVoiceTool({
          sessionId: `s-${reservationId}`, unitId: stay.unitId, reservationId,
          request: { name, args: name === 'get_unit_context' ? { query: 'door code keybox access check-in' } : {} },
        } as Parameters<typeof v2t.executeVoiceTool>[0]);
        produced.push(JSON.stringify(result));
      }
      v2t.observeGuestSpeech(`s-${reservationId}`, stay.unitId, reservationId, `I typed the code ${codes[0]} and the door is still locked, we are locked out`);
      produced.push(JSON.stringify(v2t.getOrCreateDraft(`s-${reservationId}`, stay.unitId, reservationId)));
      produced.push(JSON.stringify(v2t.getSessionTrace(`s-${reservationId}`)));
    }
    v2t.dispose?.();
    expect(produced.length).toBeGreaterThan(0);
    for (const text of [...produced, ...logs]) expect(hasCode(text), text.slice(0, 200)).toBe(false);
  });
});
