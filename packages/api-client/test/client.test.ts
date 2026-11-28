import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ApiClientError,
  createGuestClient,
  createIntakeClient,
  createStaffClient,
  parseSseChunk,
  signIntake,
} from '../src/index.js';

const SECRET = 'x'.repeat(40);

describe('signIntake', () => {
  it('matches HMAC-SHA256(secret, timestamp + "." + body)', async () => {
    const body = '{"a":1}';
    const h = await signIntake(SECRET, body, 1_700_000_000_000);
    const expected = createHmac('sha256', SECRET).update(`1700000000.${body}`).digest('hex');
    expect(h['x-arbio-timestamp']).toBe('1700000000');
    expect(h['x-arbio-signature']).toBe(`sha256=${expected}`);
  });
});

describe('parseSseChunk', () => {
  it('splits frames and keeps the remainder', () => {
    const { frames, rest } = parseSseChunk(
      'event: ready\ndata: {"at":"x"}\n\nevent: event\nid: s:1\ndata: {"seq":1}\n\nevent: hea',
    );
    expect(frames).toEqual([
      { event: 'ready', data: '{"at":"x"}' },
      { event: 'event', id: 's:1', data: '{"seq":1}' },
    ]);
    expect(rest).toBe('event: hea');
  });
});

describe('clients', () => {
  it('staff decide accepts 207 and throws typed errors otherwise', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const staff = createStaffClient({
      baseUrl: 'http://api/',
      fetch: async (url, init) => {
        calls.push({ url, ...(init ? { init } : {}) });
        if (url.endsWith('/decisions'))
          return new Response(JSON.stringify({ results: [] }), { status: 207 });
        return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'no' } }), {
          status: 401,
        });
      },
    });
    await expect(staff.decide([{ cardId: 'c', outcome: 'confirm' }])).resolves.toEqual({
      results: [],
    });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      decisions: [{ cardId: 'c', outcome: 'confirm' }],
    });
    expect(calls[0]?.init?.credentials).toBe('include');
    await expect(staff.inbox()).rejects.toBeInstanceOf(ApiClientError);
  });

  it('guest client sends the bearer token', async () => {
    let auth = '';
    const guest = createGuestClient({
      baseUrl: 'http://api',
      token: 'tok',
      fetch: async (_url, init) => {
        auth = new Headers(init?.headers).get('authorization') ?? '';
        return new Response(
          JSON.stringify({ reservationId: 'r', tickets: [], backupCodeReady: false }),
        );
      },
    });
    await guest.status();
    expect(auth).toBe('Bearer tok');
  });

  it('intake validates with the core schema and signs the exact body', async () => {
    let seen: { body: string; sig: string; ts: string } | null = null;
    const intake = createIntakeClient({
      baseUrl: 'http://api',
      secret: SECRET,
      fetch: async (_url, init) => {
        const h = new Headers(init?.headers);
        seen = {
          body: String(init?.body),
          sig: h.get('x-arbio-signature') ?? '',
          ts: h.get('x-arbio-timestamp') ?? '',
        };
        return new Response(
          JSON.stringify({ ticketId: 'cas-1', duplicate: false, proposalIds: [] }),
          {
            status: 202,
          },
        );
      },
    });
    await intake.intent({
      schemaVersion: 1,
      intentId: 'bipo-1',
      kind: 'guest_reports_problem',
      channel: 'voice',
      botId: 'bipo',
      reservationId: 'rsv-3eeb36b503f1',
      occurredAt: '2026-11-28T10:00:00+01:00',
      details: { text: 'cold shower' },
      confidence: 0.9,
    });
    const s = seen as unknown as { body: string; sig: string; ts: string };
    const expected = createHmac('sha256', SECRET).update(`${s.ts}.${s.body}`).digest('hex');
    expect(s.sig).toBe(`sha256=${expected}`);
    // Strict schema: a bot cannot smuggle an action field.
    await expect(
      intake.intent({ tier: 'safe_auto' } as unknown as Parameters<typeof intake.intent>[0]),
    ).rejects.toThrow();
  });
});
