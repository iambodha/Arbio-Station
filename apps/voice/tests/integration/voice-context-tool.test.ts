import { describe, expect, it, vi } from 'vitest';
import { LiveServerMessage, type LiveCallbacks, type LiveConnectConfig, type LiveSendToolResponseParameters } from '@google/genai';
import type { SourceReference } from '@arbio-station/voice-protocol';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders, SYNTHETIC_UNIT } from '../../packages/core/src/testing/fakes';
import { connectVoice } from '../../packages/providers/src/voice';

const publicFact: SourceReference = { id: 'approved-blankets', title: 'Synthetic house guide', unitId: SYNTHETIC_UNIT, version: '1', excerpt: 'Spare blankets are in the bedroom wardrobe.', kind: 'house', maySpeak: true, mayDisplay: true };

function harness(search: (query: string, unitId: string) => Promise<SourceReference[]>) {
  const providers = createFakeProviders();
  const context = createFakeContext();
  context.repository.search = search;
  const responses: LiveSendToolResponseParameters[] = [];
  const providerTranscripts: Array<{ role: string; final: boolean; sourceIds: string[] }> = [];
  let wireCallbacks: LiveCallbacks | undefined;
  let liveConfig: LiveConnectConfig | undefined;
  providers.connectVoice = (language, epoch, callbacks) => connectVoice({ googleApiKey: 'dummy-test-key', liveModel: 'gemini-3.8-live', supervisorModel: 'unused', translationModel: 'unused', publicBaseUrl: 'http://localhost' }, language, epoch, {...callbacks,onTranscript:item=>{providerTranscripts.push({role:item.role,final:item.final,sourceIds:[...item.sourceIds]});callbacks.onTranscript(item);}}, {
    connectLiveSession: async params => {
      wireCallbacks = params.callbacks;
      liveConfig = params.config;
      return { sendRealtimeInput: () => undefined, sendClientContent: () => undefined, sendToolResponse: response => responses.push(response), close: () => undefined };
    }
  });
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: SYNTHETIC_UNIT, webOrigin: 'http://localhost:5173' });
  return {
    controller, providers, responses, providerTranscripts,
    config: () => liveConfig,
    message: (payload: object) => wireCallbacks?.onmessage(Object.assign(new LiveServerMessage(), payload)),
    call: (id: string) => {
      const declaration = liveConfig?.tools?.flatMap(tool => 'functionDeclarations' in tool ? tool.functionDeclarations ?? [] : [])[0];
      expect(declaration?.name, 'A production-wired context tool must actually be registered').toBeTruthy();
      wireCallbacks?.onmessage(Object.assign(new LiveServerMessage(), { toolCall: { functionCalls: [{ id, name: declaration!.name, args: { query: 'Where are the spare blankets?' } }] } }));
    }
  };
}

describe('production voice adapter ↔ core context lookup', () => {
  it('keeps source linkage when the service ends an empty turn after the tool response but before speaking the answer',async()=>{
    const h=harness(async()=>[publicFact]);
    const {session}=await h.controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    try{
      h.controller.store.join(session.id,'guest');await h.controller.runtime(session.id).participantJoined();
      h.call('real-ordering-call');await vi.waitFor(()=>expect(h.responses).toHaveLength(1));
      // Actual regular Live ordering, captured with synthetic data: tool call → response →
      // empty turnComplete → first answer PCM/transcription → final turnComplete.
      h.message({serverContent:{turnComplete:true}});
      h.message({serverContent:{modelTurn:{parts:[{inlineData:{data:Buffer.alloc(320,1).toString('base64'),mimeType:'audio/pcm;rate=24000'}}]},outputTranscription:{text:'The blankets are in the bedroom wardrobe.'}}});
      h.message({serverContent:{turnComplete:true}});
      expect(h.providerTranscripts.find(item=>item.role==='arbio-station'&&item.final)?.sourceIds,'Provider must retain the evidence through the empty turn').toContain(publicFact.id);
      const answer=h.controller.store.get(session.id)!.transcript.find(item=>item.role==='arbio-station'&&item.kind==='assistant'&&item.final);
      expect(answer?.sourceIds,'Core must preserve verified voice evidence in its observable record').toContain(publicFact.id);
    }finally{await h.controller.shutdown();}
  });
  it('serves a real model request from unit-scoped speakable context without waiting for supervisor inference', async () => {
    const search = vi.fn(async () => [publicFact, { ...publicFact, id: 'private', excerpt: 'PRIVATE SENTINEL', maySpeak: false }, { ...publicFact, id: 'other-unit', unitId: 'another-unit', excerpt: 'OTHER UNIT SENTINEL' }]);
    const h = harness(search);
    const { session } = await h.controller.createSession({ language: 'en', humanLanguage: 'fr', transport: 'local' });
    try {
      h.controller.store.join(session.id, 'guest'); await h.controller.runtime(session.id).participantJoined();
      h.call('real-call-1');
      await vi.waitFor(() => expect(h.responses).toHaveLength(1));
      expect(search).toHaveBeenCalledWith('Where are the spare blankets?', SYNTHETIC_UNIT, session.id);
      expect(h.providers.supervisorCalls).toHaveLength(0);
      const response = h.responses[0]!.functionResponses;
      expect(JSON.stringify(response)).toContain('real-call-1');
      expect(JSON.stringify(response)).toContain('bedroom wardrobe');
      expect(JSON.stringify(response)).not.toMatch(/PRIVATE SENTINEL|OTHER UNIT SENTINEL/);
    } finally { await h.controller.shutdown(); }
  });

  it('drops a pending lookup after the operator switches to the human conversation', async () => {
    let resolve!: (sources: SourceReference[]) => void;
    const search = vi.fn(() => new Promise<SourceReference[]>(finish => { resolve = finish; }));
    const h = harness(search);
    const { session } = await h.controller.createSession({ language: 'en', humanLanguage: 'fr', transport: 'local' });
    try {
      h.controller.store.join(session.id, 'guest'); await h.controller.runtime(session.id).participantJoined();
      h.call('obsolete-call-1');
      await vi.waitFor(() => expect(search).toHaveBeenCalled());
      await h.controller.setMode(session.id, 'direct', 'operator');
      resolve([publicFact]); await new Promise(finish => setTimeout(finish, 20));
      expect(h.responses).toHaveLength(0);
    } finally { await h.controller.shutdown(); }
  });
});
