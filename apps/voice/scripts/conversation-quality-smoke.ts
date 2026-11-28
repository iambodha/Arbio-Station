/** Real voice + real supervisor through the session runtime, with synthetic typed input. */
import { mkdir, writeFile } from 'node:fs/promises';
import type { TranscriptItem } from '../packages/contracts/src/index';
import { MemoryPersistence, SessionController } from '../packages/core/src/index';
import { createFakeContext, DEMO_UNIT } from '../packages/core/src/testing/fakes';
import * as providerModule from '../packages/providers/src/index';
import { bindProviders } from '../apps/server/src/wiring';

if (process.env.ALLOW_LIVE_SMOKE_TESTS !== 'true' || !process.env.GOOGLE_API_KEY) {
  console.error('Explicit live opt-in and configured Google access are required. No values were printed.');
  process.exit(2);
}

const providers = bindProviders(providerModule, {
  googleApiKey: process.env.GOOGLE_API_KEY,
  liveModel: 'gemini-3.8-live', liveApiVersion: 'v1beta', voiceName: 'Puck', voiceTemperature: 1,
  supervisorModel: 'gemini-3.5-flash', translationModel: 'gradium-s2s', publicBaseUrl: 'http://localhost'
});
const context = createFakeContext([]);
const controller = new SessionController({
  providers, context, persistence: new MemoryPersistence(),
  unitId: DEMO_UNIT, webOrigin: 'http://localhost:5173'
});
const { session } = await controller.createSession({ language: 'en', humanLanguage: 'fr', transport: 'local' });
let audioFrames = 0;
controller.subscribe({ snapshotChanged: () => undefined, guidance: () => undefined, stopped: () => undefined, audio: () => { audioFrames += 1; } });
const runtime = controller.runtime(session.id);

const assistantItems = (): TranscriptItem[] => controller.store.get(session.id)!.transcript
  .filter(item => item.role === 'arbio-station' && item.kind === 'assistant' && item.final);

async function nextAnswer(previousIds: Set<string>, accepts: (item: TranscriptItem) => boolean = () => true): Promise<TranscriptItem> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const answer = assistantItems().find(item => !previousIds.has(item.id) && accepts(item));
    if (answer) return answer;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Synthetic conversation did not return a completed observable answer.');
}

try {
  controller.store.join(session.id, 'guest');
  await runtime.participantJoined();
  const report = 'The bedroom has been cold since last night. The living room is warm. I already turned the thermostat up and checked that the window is closed. For now, just acknowledge and keep these details. Do not offer troubleshooting or ask more questions yet.';
  runtime.handleText('guest', report, 'en');
  const first = await nextAnswer(new Set());
  await runtime.settled();
  await new Promise(resolve => setTimeout(resolve, 2_000));
  const afterObservation = assistantItems();
  const noExtraTurn = afterObservation.length === 1;
  const noIntakeQuestion = !first.text.includes('?');

  const previous = new Set(afterObservation.map(item => item.id));
  runtime.handleText('guest', 'What details have you kept about this problem? Please do not ask me to repeat them.', 'en');
  const recall = await nextAnswer(previous);
  await runtime.settled();
  const recalledFacts = {
    bedroom: /bedroom/i.test(recall.text), livingRoom: /living room|lounge/i.test(recall.text),
    onset: /last night|since.*night/i.test(recall.text), thermostat: /thermostat/i.test(recall.text), window: /window/i.test(recall.text)
  };
  const sourceId = 'synthetic-core-blankets-v1';
  context.repository.search = async () => [{
    id: sourceId, title: 'SYNTHETIC house guide', unitId: DEMO_UNIT, version: '1',
    kind: 'house', maySpeak: true, mayDisplay: true,
    excerpt: 'Spare blankets are on the top shelf of the bedroom wardrobe.'
  }];
  const beforeFact = new Set(assistantItems().map(item => item.id));
  runtime.handleText('guest', 'Where are the spare blankets in this apartment?', 'en');
  const houseAnswer = await nextAnswer(beforeFact, item => /wardrobe/i.test(item.text) && item.sourceIds.includes(sourceId));
  await runtime.settled();
  const factualLookupRecorded = houseAnswer.sourceIds.includes(sourceId) && /wardrobe/i.test(houseAnswer.text);
  const supervisorHealthy = !runtime.providerHealth().some(health => /supervisor/i.test(health.id) && ['failed', 'degraded'].includes(health.state));
  const passed = noExtraTurn && noIntakeQuestion && Object.values(recalledFacts).every(Boolean) && factualLookupRecorded && audioFrames > 0 && supervisorHealthy;
  const result = {
    syntheticOnly: true, scope: 'Actual Gemini voice + contextual LLM through core; typed guest input, in-memory synthetic context. No browser, microphone, Gradium or acoustic measurement.',
    passed, noExtraTurn, noIntakeQuestion, recalledFacts, factualLookupRecorded, audioFrames, supervisorHealthy,
    guidanceActions: controller.store.get(session.id)!.guidance.map(item => ({ action: item.action, status: item.status })),
    syntheticOutput: { first: first.text, recall: recall.text, houseAnswer: houseAnswer.text }
  };
  await mkdir('.data/voice-quality', { recursive: true });
  await writeFile('.data/voice-quality/integrated-conversation.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ passed, noExtraTurn, noIntakeQuestion, recalledFacts, factualLookupRecorded, audioFrames, supervisorHealthy }));
  if (!passed) process.exitCode = 1;
} catch {
  console.error('Integrated synthetic conversation did not complete. No credentials or private data were printed.');
  process.exitCode = 1;
} finally {
  await controller.shutdown();
}
