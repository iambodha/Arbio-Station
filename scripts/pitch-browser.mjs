// Real-browser pitch workflow. Start main's API, voice and web first.
// Credentials stay in the ignored local demo file; never print tokens or passwords.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { totp } from '../apps/api/src/auth/totp.ts';

const require = createRequire(new URL('../apps/voice/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const web = process.env.PITCH_WEB_URL ?? 'http://127.0.0.1:15174';
const api = process.env.PITCH_API_URL ?? 'http://127.0.0.1:18787';
const artifacts = fileURLToPath(new URL('../test-results/pitch/', import.meta.url));
await mkdir(artifacts, { recursive: true });
await expect.poll(async () => {
  try { return (await fetch(`${api}/health`)).ok; } catch { return false; }
}, { timeout: 120000 }).toBe(true);
const credentials = JSON.parse(await readFile(new URL('../apps/api/.data/demo-credentials.json', import.meta.url), 'utf8'));
const account = credentials.accounts.find(a => a.staffId === (process.env.PITCH_STAFF_ID ?? 'lena.hartmann'));
if (!account) throw new Error('Start the local API with DEMO_MODE and DEMO_CREDENTIALS_FILE first.');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const staffContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const staff = await staffContext.newPage();
const errors = [];
let guestPage;
const watch = page => {
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 500) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
};
watch(staff);
try {
  await staff.goto(`${web}/staff`);
  await staff.getByLabel('Email', { exact: true }).fill(account.email);
  await staff.getByLabel('Password', { exact: true }).fill(account.password);
  await staff.getByRole('button', { name: /^continue$|sign in/i }).click();
  await staff.getByLabel('6-digit code', { exact: true }).fill(totp(account.totpSecret));
  await staff.getByRole('button', { name: /^continue$|verify|confirm/i }).click();
  await expect(staff.getByRole('navigation', { name: 'Staff', exact: true })).toBeVisible({ timeout: 20000 });
  console.log('PASS staff password + TOTP sign-in');
  const reservationId = 'rsv-3eeb36b503f1';
  const linkResponse = await staffContext.request.post(`${api}/v1/guest-links`, {
    headers: { origin: web, 'idempotency-key': `pitch-link-${Date.now()}` }, data: { reservationId },
  });
  if (linkResponse.status() !== 201 && linkResponse.status() !== 200) throw new Error(`guest link: ${linkResponse.status()} ${await linkResponse.text()}`);
  const link = await linkResponse.json();
  await writeFile(new URL('../apps/api/.data/pitch-guest.json', import.meta.url), JSON.stringify({ token: link.token, reservationId }));
  const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
  const guest = await guestContext.newPage();
  guestPage = guest;
  watch(guest);
  const guestUrl = `${web}/s/${reservationId}#t=${link.token}`;
  await guest.goto(guestUrl);
  await expect(guest.getByRole('navigation').first()).toBeVisible({ timeout: 20000 });
  console.log('PASS guest link and stay load');
  await guest.goto(`${web}/s/${reservationId}/station`);
  await guest.getByRole('textbox').fill('The heating in my apartment is broken and it is freezing.');
  const turnResponse = guest.waitForResponse(r => r.request().method() === 'POST' && /\/conversations\/[^/]+\/turns$/.test(new URL(r.url()).pathname));
  await guest.getByRole('button', { name: /send/i }).click();
  const turn = await (await turnResponse).json();
  await writeFile(`${artifacts}/turn-result.json`, JSON.stringify(turn, null, 2));
  expect(turn.caseIds?.length).toBeGreaterThan(0);
  await expect(guest.locator('ol li').filter({ hasText: /passed|team|send this|received/i }).last()).toBeVisible({ timeout: 60000 });
  console.log('PASS guest typed turn receives central reply');
  await staff.bringToFront();
  await staff.goto(`${web}/staff/cases/${turn.caseIds[0]}`);
  await expect(staff.getByText('The heating in my apartment is broken and it is freezing.', { exact: false }).first()).toBeVisible({ timeout: 20000 });
  console.log('PASS guest report reaches the correct staff team and case workspace');
  const claim = staff.getByRole('button', { name: 'Claim', exact: true });
  if (await claim.isVisible()) {
    const command = staff.waitForResponse(r => r.request().method() === 'POST' && /\/claim$/.test(new URL(r.url()).pathname));
    await claim.click();
    expect((await command).ok()).toBe(true);
  }
  await expect(staff.getByRole('button', { name: 'Release', exact: true })).toBeVisible();
  console.log('PASS staff claims the case');
  const approve = staff.getByRole('button', { name: 'Approve', exact: true }).first();
  await expect(approve).toBeVisible({ timeout: 90000 });
  const decision = staff.waitForResponse(r => r.request().method() === 'POST' && /\/approvals\/[^/]+\/approve$/.test(new URL(r.url()).pathname));
  await approve.click();
  const decided = await decision;
  if (!decided.ok()) throw new Error(`approval: ${decided.status()} ${await decided.text()}`);
  console.log('PASS staff approves the proposed action');
  await guest.reload();
  await expect(guest.locator('ol li').filter({ hasText: 'The heating in my apartment is broken and it is freezing.' })).toHaveCount(1);
  console.log('PASS conversation restores once after reload');
  await staff.bringToFront();
  await expect(staff.getByText('action.execution_confirmed · Job Runner', { exact: false }).last()).toBeVisible({ timeout: 30000 });
  console.log('PASS durable worker confirms the simulated repair action');
  await staff.getByRole('button', { name: 'Confirm fix', exact: true }).click();
  await staff.getByLabel('Verification summary', { exact: true }).fill('Pitch simulation: heating restored and verified by staff.');
  const resolution = staff.waitForResponse(r => r.request().method() === 'POST' && /\/confirm-fix$/.test(new URL(r.url()).pathname));
  await staff.getByRole('button', { name: 'Confirm Confirm fix', exact: true }).click();
  const resolved = await resolution;
  if (!resolved.ok()) throw new Error(`resolution: ${resolved.status()} ${await resolved.text()}`);
  await expect(staff.getByRole('button', { name: 'Reopen case', exact: true })).toBeVisible({ timeout: 20000 });
  await guest.bringToFront();
  await guest.goto(`${web}/s/${reservationId}/issues`);
  await guest.getByRole('button', { name: 'Resolved', exact: true }).click();
  await guest.locator(`a[href$="/issues/${turn.caseIds[0]}"]`).click();
  await expect(guest.getByText('Fixed', { exact: true }).first()).toBeVisible({ timeout: 20000 });
  console.log('PASS staff verifies the repair and guest sees Fixed in the resolved case');
  await staff.screenshot({ path: `${artifacts}/staff.png`, fullPage: true });
  await guest.screenshot({ path: `${artifacts}/guest.png`, fullPage: true });
  await writeFile(`${artifacts}/guest-text.txt`, await guest.locator('body').innerText());
  await writeFile(`${artifacts}/staff-text.txt`, await staff.locator('body').innerText());
  console.log('Browser snapshots saved.');
  expect(errors).toEqual([]);
  await guestContext.close();
} catch (error) {
  if (guestPage) {
    await guestPage.screenshot({ path: `${artifacts}/guest-failure.png`, fullPage: true });
    await writeFile(`${artifacts}/guest-failure-text.txt`, await guestPage.locator('body').innerText());
  }
  await staff.screenshot({ path: `${artifacts}/failure.png`, fullPage: true });
  await writeFile(`${artifacts}/failure-text.txt`, await staff.locator('body').innerText());
  throw error;
} finally { await browser.close(); }
