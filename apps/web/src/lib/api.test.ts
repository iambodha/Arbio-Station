import { afterEach, describe, expect, it, vi } from 'vitest';
import { approveDocument } from './api';

const documentPayload = {
  id: 'doc-fixture',
  title: 'Synthetic house guide',
  unitId: 'demo-unit',
  version: 'v1',
  kind: 'house',
  pages: [{ page: 1, text: 'Use the blue umbrella.' }],
  approved: true,
  createdAt: '2026-01-01T09:00:00.000Z',
  disclosure: { maySpeak: true, mayDisplay: true }
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('document approval API serialisation', () => {
  it('sends the operator disclosure as an explicit nested protocol object', async () => {
    const calls: { input: unknown; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      calls.push({ input, ...(init ? { init } : {}) });
      return new Response(JSON.stringify(documentPayload), { status: 200 });
    });

    const result = await approveDocument('session fixture', 'dummy-operator-token', 'doc fixture', { maySpeak: true, mayDisplay: false });

    expect(result.disclosure).toEqual({ maySpeak: true, mayDisplay: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe('/api/sessions/session%20fixture/documents/doc%20fixture/approve');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ disclosure: { maySpeak: true, mayDisplay: false } }));
    expect((calls[0]?.init?.headers as Headers).get('content-type')).toBe('application/json');
  });

  it('keeps omitted disclosure explicit-empty rather than inventing permissions', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', async (_input: unknown, init?: RequestInit) => {
      bodies.push(init?.body);
      return new Response(JSON.stringify({ ...documentPayload, disclosure: { maySpeak: false, mayDisplay: false } }), { status: 200 });
    });

    await approveDocument('session', 'dummy-operator-token', 'doc');
    expect(bodies[0]).toBe('{}');
  });
});
