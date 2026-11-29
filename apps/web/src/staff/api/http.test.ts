import { describe, expect, it, vi } from 'vitest';
import { MeSchema, CopilotMessageAcceptedSchema } from '@arbio-station/contracts';
import { Http } from './http';
import * as F from './fixtures.test-support';

describe('HTTP status and cancellation', () => {
  it.each([201, 202, 204])('rejects unexpected success status %s for a 200 operation', async status => {
    const response = status === 204 ? new Response(null, { status }) : F.json(F.me, status);
    await expect(new Http({ fetch: vi.fn().mockResolvedValue(response) }).request('getMe', MeSchema)).rejects.toMatchObject({ status: 502, title: 'Unexpected API success status' });
  });
  it.each([200, 201])('does not treat status %s as the documented 202 acceptance', async status => {
    const http = new Http({ fetch: vi.fn().mockResolvedValue(F.json({}, status)) });
    await expect(http.request('postCopilotMessage', CopilotMessageAcceptedSchema, { params: { caseId: F.caseId }, key: 'accepted-key', body: { text: 'Hello', clientMessageId: 'trn_00000001' } })).rejects.toMatchObject({ status: 502, title: 'Unexpected API success status' });
  });
  it.each([200, 400])('preserves abort during status %s body parsing', async status => {
    const abort = new AbortController();
    const response = F.json(F.me, status);
    response.json = async () => { abort.abort(); throw abort.signal.reason; };
    await expect(new Http({ fetch: vi.fn().mockResolvedValue(response) }).request('getMe', MeSchema, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
