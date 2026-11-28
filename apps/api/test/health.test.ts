import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('api skeleton', () => {
  it('answers /health', async () => {
    const res = await createApp().request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});
