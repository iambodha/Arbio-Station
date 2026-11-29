import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptItem, SupervisorResult } from '@arbio-station/voice-protocol';
import { MemoryPersistence, SessionController } from '@arbio-station/core';
import { createFakeContext, createFakeProviders, SYNTHETIC_UNIT, pcmBase64 } from '../../packages/core/src/testing/fakes';
import { connectTranscription } from '../../packages/providers/src/transcription';

class GradiumWire extends EventEmitter {
  readonly readyState=1;
  readonly bufferedAmount=0;
  readonly messages: Array<{type:string}> = [];
  send(data:string):void {
    const message=JSON.parse(data) as {type:string};this.messages.push(message);
    if(message.type==='setup')queueMicrotask(()=>this.emit('message',JSON.stringify({type:'ready'})));
    if(message.type==='end_of_stream')queueMicrotask(()=>this.emit('message',JSON.stringify({type:'end_of_stream'})));
  }
  close():void{this.emit('close',1000,Buffer.alloc(0));}
  terminate():void{this.close();}
}

function setup(caps:Parameters<typeof createFakeProviders>[0]={}) {
  const providers=createFakeProviders(caps);
  const controller=new SessionController({providers,context:createFakeContext(),persistence:new MemoryPersistence(),unitId:SYNTHETIC_UNIT,webOrigin:'http://localhost:5173'});
  return {providers,controller};
}

describe('cross-package voice lifecycle regressions',()=>{
  it('does not silently lose a translation direction while another provider is still connecting',async()=>{
    const {providers,controller}=setup();
    const baseConnect=providers.connectTranscription.bind(providers);
    let resume:(()=>void)|undefined;
    let humanSttStarted=false;
    providers.connectTranscription=async(options,callbacks)=>{
      if(options.role==='human'){
        humanSttStarted=true;
        await new Promise<void>(resolve=>{resume=resolve;});
      }
      return baseConnect(options,callbacks);
    };
    const {session}=await controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    const runtime=controller.runtime(session.id);
    let changing:Promise<unknown>|undefined;
    try{
      controller.store.join(session.id,'guest');await runtime.participantJoined();
      controller.store.join(session.id,'human');await runtime.participantJoined();
      changing=controller.setMode(session.id,'translated','operator');
      await vi.waitFor(()=>expect(humanSttStarted).toBe(true));
      const record=controller.store.get(session.id)!;
      expect(runtime.handleAudio('guest',{pcm:pcmBase64(),sampleRate:16000,sequence:0,modeEpoch:record.modeEpoch})).toBeNull();
      const translated=providers.open('translation').some(conn=>conn.options.sourceRole==='guest'&&conn.frames.length>0);
      const guestId=record.participants.find(participant=>participant.role==='guest')!.id;
      const accounted=record.gaps.some(gap=>gap.participantId===guestId&&/translation/i.test(gap.reason));
      expect(translated||accounted,'The required direction must receive audio or honestly record its missing coverage').toBe(true);
    }finally{
      resume?.();await changing;await controller.shutdown();
    }
  });
  it('keeps real Gradium STT accepting originals across multiple conversation epochs',async()=>{
    const {providers,controller}=setup({voice:false,supervisor:false,translation:false});
    const wires:GradiumWire[]=[];
    providers.connectTranscription=(options,callbacks)=>connectTranscription({gradiumApiKey:'dummy-test-key',liveModel:'unused',supervisorModel:'unused',translationModel:'',publicBaseUrl:'http://localhost'},options,callbacks,{
      createWebSocket:()=>{const wire=new GradiumWire();wires.push(wire);queueMicrotask(()=>wire.emit('open'));return wire;},eosDrainTimeoutMs:5,
    });
    const created=await controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    const id=created.session.id;const runtime=controller.runtime(id);
    try {
      controller.store.join(id,'guest');await runtime.participantJoined();
      for(const [sequence,mode] of (['ai','direct','ai'] as const).entries()) {
        await controller.setMode(id,mode,'operator');
        const epoch=controller.store.get(id)!.modeEpoch;
        expect(runtime.handleAudio('guest',{pcm:pcmBase64(),sampleRate:16000,sequence,modeEpoch:epoch})).toBeNull();
      }
      expect(wires).toHaveLength(1);
      expect(wires[0]!.messages.filter(message=>message.type==='audio')).toHaveLength(3);
    } finally {await controller.shutdown();}
  });

  it('restores human corrections to Arbio Station without operator-only material on hand-back',async()=>{
    const {providers,controller}=setup();const restored:TranscriptItem[][]=[];
    const connect=providers.connectVoice.bind(providers);
    providers.connectVoice=async(...args)=>({...await connect(...args),restoreContext:items=>restored.push(structuredClone(items))});
    const {session}=await controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    const runtime=controller.runtime(session.id);
    const original=(role:'guest'|'human',text:string)=>controller.store.appendTranscript(session.id,{participantId:role,role,kind:'original',language:'en',text,sourceIds:[],delivery:'received',provider:'test',modeEpoch:controller.store.get(session.id)!.modeEpoch,final:true});
    try {
      controller.store.join(session.id,'guest');await runtime.participantJoined();
      original('guest','The bedroom is cold.');
      await controller.setMode(session.id,'direct','operator');
      original('human','Confirmed: only the bedroom, the lounge is warm.');
      controller.store.appendTranscript(session.id,{participantId:'operator',role:'system',kind:'notice',language:'en',text:'PRIVATE OPERATOR SENTINEL',sourceIds:[],delivery:'generated',recipient:'operator',provider:'test',modeEpoch:1,final:true});
      await controller.setMode(session.id,'ai','operator');
      const history=restored.at(-1)!;
      expect(history.some(item=>item.text.includes('only the bedroom'))).toBe(true);
      expect(history.some(item=>item.text.includes('PRIVATE OPERATOR'))).toBe(false);
    } finally {await controller.shutdown();}
  });

  it('clears recipient playback when the voice provider detects barge-in',async()=>{
    const {providers,controller}=setup();const stops:Array<string[]|undefined>=[];
    controller.subscribe({snapshotChanged:()=>undefined,audio:()=>undefined,guidance:()=>undefined,stopped:(_id,_epoch,recipients)=>stops.push(recipients)});
    const {session}=await controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    const runtime=controller.runtime(session.id);
    try {
      controller.store.join(session.id,'guest');await runtime.participantJoined();
      const voice=providers.open('voice')[0]!;
      voice.callbacks.onTranscript({participantId:'arbio-station',role:'arbio-station',kind:'assistant',language:'en',text:'The instructions begin',sourceIds:[],delivery:'generated',recipient:'guest',provider:'test',modeEpoch:0,final:false});
      voice.callbacks.onInterrupted?.();
      expect(stops.at(-1)).toEqual(['guest']);
      expect(controller.store.get(session.id)!.transcript.find(item=>item.role==='arbio-station')?.delivery).toBe('interrupted');
    } finally {await controller.shutdown();}
  });

  it('discards pending advice after an ordinary spoken correction without requiring explicit supersedes metadata',async()=>{
    const {providers,controller}=setup({voice:false});
    let resolveFirst!:(result:SupervisorResult)=>void;
    providers.supervisorResult=()=>new Promise(resolve=>{resolveFirst=resolve;});
    const {session}=await controller.createSession({language:'en',humanLanguage:'fr',transport:'local'});
    const runtime=controller.runtime(session.id);
    try {
      controller.store.join(session.id,'guest');await runtime.participantJoined();
      runtime.handleText('guest','The kitchen tap is cold.','en');
      await new Promise(resolve=>setTimeout(resolve,0));
      expect(providers.supervisorCalls).toHaveLength(1);
      runtime.handleText('guest','Actually, only the shower is cold.','en');
      providers.supervisorResult={action:'wait',text:'',sourceIds:[],uncertainties:[]};
      resolveFirst({action:'clarify',text:'Ask about the kitchen tap.',sourceIds:[],uncertainties:[]});
      await runtime.settled();
      expect(controller.store.get(session.id)!.guidance.some(item=>item.discardReason==='newer guest speech arrived')).toBe(true);
      expect(controller.store.get(session.id)!.transcript.some(item=>item.role==='arbio-station'&&item.text.includes('kitchen tap'))).toBe(false);
    } finally {await controller.shutdown();}
  });
});
