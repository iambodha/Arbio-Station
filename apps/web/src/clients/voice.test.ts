import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './voice';
import { createVoiceClient } from './voice';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('createVoiceClient', () => {
  it('falls back to the scripted demo voice when the server is unreachable, and never echoes typed text', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('connection refused')));
    vi.stubGlobal('location', { search: '?demo=1' });
    vi.useFakeTimers();
    const v = createVoiceClient();
    const got: ChatMessage[] = [];
    v.onMessage(m => got.push(m));
    await v.start({ locale: 'en', unitId: 'unt-a80ad179fd0b' });
    expect(v.live).toBe(false);
    expect(got.map(m => m.from)).toEqual(['station']); // greeting
    v.sendText('Where is the heater?');
    await vi.advanceTimersByTimeAsync(1000);
    expect(got.map(m => m.from)).toEqual(['station', 'station']);
    expect(got[1]?.text).toContain('hallway cupboard');
    await v.stop();
  });

  it('falls back when the server has no Gemini voice key', async () => {
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === 'guest.demo' ? '1' : null });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ session: { demo: true, providers: [{ id: 'gemini-voice', configured: false }] }, tokens: {}, links: {} }), { status: 201 }));
    const v = createVoiceClient();
    await v.start({ locale: 'de', unitId: 'u' });
    expect(v.live).toBe(false);
    await v.stop();
  });
});
