import { describe, expect, it } from 'vitest';
import { gateGuidance, type GuidanceRequest } from './guidance';
import { MemoryPersistence } from './persistence';
import { SessionStore } from './store';
import { otherUnitSource, privateHistory, wifiSource } from './testing/fakes';

function setup() {
  const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: 'synthetic-unit-01' });
  const { record } = store.create({ language: 'en', humanLanguage: 'de', transport: 'local' });
  const guest = store.join(record.id, 'guest');
  const say = (text: string) => store.appendTranscript(record.id, {
    participantId: guest.id, role: 'guest', kind: 'original', language: 'en', text, sourceIds: [], delivery: 'received', provider: 't', modeEpoch: record.modeEpoch, final: true
  })!;
  return { store, record, say };
}

const answer = { action: 'answer', text: 'The Wi-Fi is DUMMY-NET.', sourceIds: ['src-wifi'], uncertainties: [], screenCard: { kind: 'source', title: 'Wi-Fi', body: 'DUMMY-NET', sourceIds: ['src-wifi'] } };
const opts = { simulated: false, now: '2026-01-01T00:00:00.000Z' };

describe('gateGuidance', () => {
  it('applies grounded, current guidance with a displayable card', () => {
    const { record, say } = setup();
    const trigger = say('what is the wifi?');
    const request: GuidanceRequest = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest', triggerItemId: trigger.id, sources: [wifiSource] };
    const decision = gateGuidance(record, request, answer, opts);
    expect(decision.guidance.status).toBe('applied');
    expect(decision.speakable).toBe(true);
    expect(decision.card?.sourceIds).toEqual(['src-wifi']);
  });

  it('rejects results from a stale mode epoch', () => {
    const { store, record, say } = setup();
    say('wifi?');
    const request: GuidanceRequest = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest', sources: [wifiSource] };
    store.changeMode(record.id, 'direct', 'operator');
    const decision = gateGuidance(record, request, answer, opts);
    expect(decision.guidance.status).toBe('discarded');
    expect(decision.guidance.discardReason).toBe('stale mode epoch');
  });

  it('rejects results based on a later-corrected statement and on any newer guest speech', () => {
    const { store, record, say } = setup();
    const kitchen = say('the kitchen tap leaks');
    const request: GuidanceRequest = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest', triggerItemId: kitchen.id, sources: [wifiSource] };
    // Non-guest activity does not invalidate the request.
    store.appendTranscript(record.id, { participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'One moment.', sourceIds: [], delivery: 'generated', recipient: 'guest', provider: 't', modeEpoch: record.modeEpoch, final: true });
    expect(gateGuidance(record, request, answer, opts).guidance.status).toBe('applied');
    // An ordinary later guest turn invalidates it (spoken corrections carry no supersedes link).
    say('actually, only the shower');
    const decision = gateGuidance(record, request, answer, opts);
    expect(decision.guidance.status).toBe('discarded');
    expect(decision.guidance.discardReason).toBe('newer guest speech arrived');
  });

  it('rejects results whose trigger was explicitly corrected', () => {
    const { store, record, say } = setup();
    const kitchen = say('the kitchen tap leaks');
    const request: GuidanceRequest = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest', triggerItemId: kitchen.id, sources: [wifiSource] };
    store.correctTranscript(record.id, kitchen.id, 'only the shower leaks', 'typed');
    expect(gateGuidance(record, request, answer, opts).guidance.status).toBe('discarded');
  });

  it('never shows a card when the guidance cites a non-displayable source (provider-stripped card IDs)', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const, sources: [wifiSource, privateHistory] };
    // The card lists only the public source, but the guidance itself also cites private history.
    const mixed = { action: 'answer', text: 'x', sourceIds: ['src-wifi', 'src-history'], uncertainties: [], screenCard: { kind: 'source', title: 'Info', body: 'PRIVATE: lockbox 0000', sourceIds: ['src-wifi'] } };
    const decision = gateGuidance(record, base, mixed, opts);
    expect(decision.guidance.status).toBe('applied');
    expect(decision.card).toBeUndefined();
    expect(decision.guidance.screenCard).toBeUndefined();
  });

  it('rebuilds guest-facing card and voice text from trusted excerpts when private input was seen (finding 17)', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const, sources: [wifiSource, privateHistory] };
    // Private text proposed while only the public source ID is cited anywhere.
    const leaky = {
      action: 'answer', text: 'Wi-Fi is DUMMY-NET; also the lockbox is 0000 like in the earlier case.', sourceIds: ['src-wifi'], uncertainties: ['earlier case lockbox'],
      screenCard: { kind: 'source', title: 'Lockbox 0000', body: 'PRIVATE: lockbox 0000', sourceIds: ['src-wifi'] }
    };
    const decision = gateGuidance(record, base, leaky, opts);
    expect(decision.guidance.status).toBe('applied');
    expect(decision.card).toMatchObject({ title: wifiSource.title, body: wifiSource.excerpt, sourceIds: ['src-wifi'] });
    expect(decision.speakable).toBe(true);
    expect(decision.voiceGuidance?.text).toContain(wifiSource.excerpt);
    expect(JSON.stringify({ card: decision.card, voice: decision.voiceGuidance })).not.toMatch(/lockbox|0000|earlier case/i);
    // Staff guidance keeps the supervisor's freeform text.
    expect(decision.guidance.text).toContain('lockbox');
    // With only public material in scope, the supervisor's own wording is kept.
    const publicOnly = gateGuidance(record, { ...base, sources: [wifiSource] }, { ...leaky, text: 'Tell the guest the Wi-Fi is DUMMY-NET.', screenCard: { kind: 'source', title: 'Wi-Fi', body: 'Network: DUMMY-NET', sourceIds: ['src-wifi'] } }, opts);
    expect(publicOnly.card).toMatchObject({ title: 'Wi-Fi', body: 'Network: DUMMY-NET' });
    expect(publicOnly.voiceGuidance?.text).toBe('Tell the guest the Wi-Fi is DUMMY-NET.');
  });

  it('rejects unresolved and other-unit sources; an LLM cannot self-grant disclosure', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const };
    expect(gateGuidance(record, { ...base, sources: [wifiSource] }, { ...answer, sourceIds: ['made-up'] }, opts).guidance.status).toBe('discarded');
    expect(gateGuidance(record, { ...base, sources: [otherUnitSource] }, { ...answer, sourceIds: ['src-other'] }, opts).guidance.discardReason).toBe('unresolved or out-of-scope source');
    const privateResult = { action: 'clarify', text: 'Is it the shower like before?', sourceIds: ['src-history'], uncertainties: [], maySpeak: true, screenCard: { kind: 'source', title: 'History', body: 'x', sourceIds: ['src-history'] } };
    const decision = gateGuidance(record, { ...base, sources: [privateHistory] }, privateResult, opts);
    expect(decision.guidance.status).toBe('applied');
    expect(decision.speakable).toBe(false);
    expect(decision.card).toBeUndefined();
  });

  it('rejects malformed or oversized output and evidence-free answers', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const, sources: [wifiSource] };
    expect(gateGuidance(record, base, { action: 'book_room' }, opts).guidance.discardReason).toBe('invalid supervisor output');
    expect(gateGuidance(record, base, { ...answer, text: 'x'.repeat(5000) }, opts).guidance.status).toBe('discarded');
    expect(gateGuidance(record, base, { ...answer, sourceIds: [] }, opts).guidance.discardReason).toBe('answer without evidence');
  });

  it('does not treat source-less guidance as speakable when private material was supplied (F2)', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const };
    const clarify = { action: 'clarify', text: 'Ask whether it is the same shower fault as the earlier case.', sourceIds: [], uncertainties: [] };
    const withPrivate = gateGuidance(record, { ...base, sources: [wifiSource, privateHistory] }, clarify, opts);
    expect(withPrivate.guidance.status).toBe('applied');
    expect(withPrivate.speakable).toBe(false);
    expect(withPrivate.speakableSources).toEqual([]);
    // A benign acknowledgement with no private material in scope is still allowed to the voice.
    const benign = gateGuidance(record, { ...base, sources: [] }, { action: 'wait', text: 'Acknowledge and keep listening.', sourceIds: [], uncertainties: [] }, opts);
    expect(benign.speakable).toBe(true);
    // Mixed citations are not speakable.
    const mixed = gateGuidance(record, { ...base, sources: [wifiSource, privateHistory] }, { ...answer, sourceIds: ['src-wifi', 'src-history'], screenCard: undefined }, opts);
    expect(mixed.speakable).toBe(false);
    expect(mixed.speakableSources.map(s => s.id)).toEqual(['src-wifi']);
  });

  it('labels local fallback cards as simulated', () => {
    const { record } = setup();
    const base = { sessionId: record.id, basedOnVersion: record.version, modeEpoch: record.modeEpoch, role: 'guest' as const, sources: [wifiSource] };
    expect(gateGuidance(record, base, answer, { ...opts, simulated: true }).card?.simulated).toBe(true);
  });
});
