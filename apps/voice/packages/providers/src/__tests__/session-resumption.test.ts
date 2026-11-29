import { describe, expect, it } from 'vitest';
import { LiveServerMessage, type LiveCallbacks, type LiveConnectConfig, type LiveSendClientContentParameters } from '@google/genai';
import type { ProviderHealth } from '@arbio-station/voice-protocol';
import { connectVoice } from '../voice';

interface FakeSocket {
  config: LiveConnectConfig;
  callbacks: LiveCallbacks;
  sent: LiveSendClientContentParameters[];
  closed: boolean;
}

async function wire(options: { failConnectAfter?: number; tavily?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const health: ProviderHealth[] = [];
  const errors: string[] = [];
  let connects = 0;
  const connection = await connectVoice(
    { googleApiKey: 'dummy-test-key', liveModel: 'gemini-3.8-live', supervisorModel: 'unused', translationModel: 'unused', publicBaseUrl: 'http://localhost', ...(options.tavily ? { tavilyApiKey: 'dummy-tavily' } : {}) },
    'it',
    0,
    {
      onTranscript: () => undefined, onAudio: () => undefined,
      onHealth: update => health.push(update), onError: error => errors.push(error.code),
      onToolRequest: () => undefined, onToolCancelled: () => undefined
    },
    {
      connectLiveSession: async params => {
        connects += 1;
        if (options.failConnectAfter !== undefined && connects > options.failConnectAfter) throw new Error('fake connect failure');
        const socket: FakeSocket = { config: params.config, callbacks: params.callbacks, sent: [], closed: false };
        sockets.push(socket);
        return {
          sendRealtimeInput: () => undefined,
          sendClientContent: message => { socket.sent.push(message); },
          sendToolResponse: () => undefined,
          close: () => { socket.closed = true; }
        };
      }
    }
  );
  const message = (socket: FakeSocket, body: Record<string, unknown>) => socket.callbacks.onmessage(Object.assign(new LiveServerMessage(), body));
  const flush = () => new Promise(resolve => setTimeout(resolve, 10));
  return { connection, sockets, health, errors, message, flush };
}

describe('Gemini Live session resumption and GoAway', () => {
  it('always asks for resumption handles and declares the confirm-before-ticket tools (web tools only with Tavily)', async () => {
    const lean = await wire();
    try {
      const config = lean.sockets[0]!.config;
      expect(config.sessionResumption).toEqual({});
      const names = config.tools?.flatMap(tool => ('functionDeclarations' in tool ? tool.functionDeclarations ?? [] : [])).map(d => d.name);
      expect(names).toEqual(['get_unit_context', 'get_stay_status', 'get_ticket_status', 'propose_ticket', 'answer_ticket_proposal']);
      expect(names).not.toContain('capture_case_update');
      expect(names).not.toContain('request_stay_action');
      const instruction = JSON.stringify(config.systemInstruction);
      expect(instruction).toContain('Italian (it)');
      expect(instruction).toContain('Live web search is not available');
    } finally { await lean.connection.close(); }
    const web = await wire({ tavily: true });
    try {
      const names = web.sockets[0]!.config.tools?.flatMap(tool => ('functionDeclarations' in tool ? tool.functionDeclarations ?? [] : [])).map(d => d.name);
      expect(names).toEqual(expect.arrayContaining(['search_public_web', 'inspect_public_page', 'pin_guest_card', 'propose_ticket']));
    } finally { await web.connection.close(); }
  });

  it('moves to a resumed socket on GoAway, with the latest handle, without reporting a disconnect', async () => {
    const h = await wire();
    try {
      const first = h.sockets[0]!;
      h.message(first, { sessionResumptionUpdate: { newHandle: 'handle-1', resumable: true } });
      h.message(first, { sessionResumptionUpdate: { newHandle: 'handle-2', resumable: true } });
      h.message(first, { goAway: { timeLeft: '5s' } });
      await h.flush();
      expect(h.sockets).toHaveLength(2);
      const second = h.sockets[1]!;
      expect(second.config.sessionResumption).toEqual({ handle: 'handle-2' });
      expect(first.closed).toBe(true);
      expect(h.errors).not.toContain('VOICE_DISCONNECTED');
      expect(h.health.at(-1)?.state).toBe('active');
      // New input goes to the resumed socket; late events of the old socket are ignored.
      h.connection.sendText('ancora una domanda');
      expect(second.sent.at(-1)?.turns).toEqual([{ role: 'user', parts: [{ text: 'ancora una domanda' }] }]);
      expect(first.sent).toHaveLength(0);
      first.callbacks.onclose?.({ code: 1000, reason: 'bye' } as CloseEvent);
      expect(h.errors).not.toContain('VOICE_DISCONNECTED');
    } finally { await h.connection.close(); }
  });

  it('resumes after an unexpected close when a handle exists, and reports a disconnect when it does not', async () => {
    const withHandle = await wire();
    try {
      const first = withHandle.sockets[0]!;
      withHandle.message(first, { sessionResumptionUpdate: { newHandle: 'handle-a', resumable: true } });
      first.callbacks.onclose?.({ code: 1011, reason: 'server restart' } as CloseEvent);
      await withHandle.flush();
      expect(withHandle.sockets).toHaveLength(2);
      expect(withHandle.sockets[1]!.config.sessionResumption).toEqual({ handle: 'handle-a' });
      expect(withHandle.errors).not.toContain('VOICE_DISCONNECTED');
    } finally { await withHandle.connection.close(); }

    const noHandle = await wire();
    try {
      // A non-resumable update clears any handle: the core must reconnect and restore context.
      noHandle.message(noHandle.sockets[0]!, { sessionResumptionUpdate: { newHandle: 'stale', resumable: true } });
      noHandle.message(noHandle.sockets[0]!, { sessionResumptionUpdate: { resumable: false } });
      noHandle.sockets[0]!.callbacks.onclose?.({ code: 1006, reason: '' } as CloseEvent);
      expect(noHandle.sockets).toHaveLength(1);
      expect(noHandle.errors).toContain('VOICE_DISCONNECTED');
      expect(noHandle.health.at(-1)?.state).toBe('failed');
    } finally { await noHandle.connection.close(); }
  });

  it('reports a disconnect when resuming after GoAway fails, so the core reconnects from scratch', async () => {
    const h = await wire({ failConnectAfter: 1 });
    try {
      h.message(h.sockets[0]!, { sessionResumptionUpdate: { newHandle: 'handle-x', resumable: true } });
      h.message(h.sockets[0]!, { goAway: { timeLeft: '1s' } });
      await h.flush();
      expect(h.errors).toContain('VOICE_DISCONNECTED');
      expect(h.health.at(-1)?.state).toBe('failed');
    } finally { await h.connection.close(); }
  });

  it('never resumes after a deliberate close', async () => {
    const h = await wire();
    h.message(h.sockets[0]!, { sessionResumptionUpdate: { newHandle: 'handle-z', resumable: true } });
    await h.connection.close();
    h.sockets[0]!.callbacks.onclose?.({ code: 1000, reason: '' } as CloseEvent);
    await h.flush();
    expect(h.sockets).toHaveLength(1);
    expect(h.errors).not.toContain('VOICE_DISCONNECTED');
  });
});
