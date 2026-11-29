// Browser microphone → Gradium/Gemini → central → one audible assistant turn.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../apps/voice/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const web = process.env.PITCH_WEB_URL ?? 'http://127.0.0.1:15174';
const input = process.env.PITCH_SPEECH_WAV;
if (!input) throw new Error('Set PITCH_SPEECH_WAV to a PCM WAV with a spoken guest question and leading silence.');
const { token, reservationId } = JSON.parse(await readFile(new URL('../apps/api/.data/pitch-guest.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${input}%noloop`] });
const context = await browser.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 844 } });
const page = await context.newPage();
const audio = [];
let snapshot;
const failures = [];
page.on('pageerror', e => failures.push(e.message));
page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
  try {
    const msg = JSON.parse(String(payload));
    if (msg.type === 'snapshot') snapshot = msg.session;
    if (msg.type === 'audio' && msg.source === 'arbio-station') audio.push({ itemId: msg.itemId, bytes: msg.pcm.length });
  } catch { /* Binary/non-protocol traffic. */ }
}));
try {
  await page.goto(`${web}/s/${reservationId}#t=${token}`);
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await page.goto(`${web}/s/${reservationId}/station`);
  await page.getByRole('button', { name: 'Tap to talk', exact: true }).click();
  await expect.poll(() => snapshot?.transcript?.filter(t => t.kind === 'original' && t.final).length ?? 0, { timeout: 90000 }).toBeGreaterThan(0);
  console.log('PASS browser microphone produces a final guest transcript');
  await expect.poll(() => snapshot?.transcript?.filter(t => t.kind === 'assistant' && t.final).length ?? 0, { timeout: 90000 }).toBeGreaterThan(0);
  await expect.poll(() => audio.length, { timeout: 30000 }).toBeGreaterThan(0);
  // Allow a competing native/central answer to arrive before evaluating uniqueness.
  await page.waitForTimeout(8000);
  const original = snapshot.transcript.filter(t => t.kind === 'original' && t.final);
  const replies = snapshot.transcript.filter(t => t.kind === 'assistant' && t.final && t.delivery !== 'interrupted');
  const result = { original: original.map(t => t.text), replies: replies.map(t => t.text), audioItems: [...new Set(audio.map(a => a.itemId))], chunks: audio.length, failures };
  await writeFile(new URL('../test-results/pitch/voice-result.json', import.meta.url), JSON.stringify(result, null, 2));
  await page.screenshot({ path: fileURLToPath(new URL('../test-results/pitch/voice.png', import.meta.url)), fullPage: true });
  expect(original).toHaveLength(1);
  expect(replies).toHaveLength(1);
  expect(result.audioItems).toHaveLength(1);
  await expect(page.locator('ol > li').filter({ hasText: /Station \(AI\)/i })).toHaveCount(1);
  expect(failures).toEqual([]);
  console.log(`PASS one guest utterance produces exactly one spoken answer (${audio.length} PCM chunks)`);
  const mic = page.locator('form button[aria-pressed]');
  await mic.click();
  await expect(mic).toHaveAttribute('aria-pressed', 'false');
  await mic.click();
  await expect(mic).toHaveAttribute('aria-pressed', 'true', { timeout: 20000 });
  await mic.click();
  console.log('PASS microphone stops and starts again without a stuck session');
} catch (error) {
  await writeFile(new URL('../test-results/pitch/voice-failure.json', import.meta.url), JSON.stringify({ snapshot, failures, audioChunks: audio.length }, null, 2));
  await writeFile(new URL('../test-results/pitch/voice-failure-text.txt', import.meta.url), await page.locator('body').innerText());
  throw error;
} finally { await browser.close(); }
