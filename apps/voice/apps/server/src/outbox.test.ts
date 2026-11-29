import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Outbox, type OutboxItem } from './outbox';

const dirs: string[] = [];
const outboxes: Outbox[] = [];
afterEach(async () => {
  for (const outbox of outboxes.splice(0)) await outbox.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'voice-outbox-'));
  dirs.push(dir);
  return dir;
}

class Transient extends Error {}

function harness(dir: string, deliver: (item: OutboxItem) => Promise<unknown>) {
  const delivered: OutboxItem[] = [];
  const failed: { item: OutboxItem; willRetry: boolean }[] = [];
  const outbox = new Outbox({
    dir, deliver,
    retryable: error => error instanceof Transient,
    describe: error => (error instanceof Error ? error.message : 'x'),
    onDelivered: item => delivered.push(item),
    onFailed: (item, _error, willRetry) => failed.push({ item: { ...item }, willRetry }),
    baseDelayMs: 10, maxDelayMs: 40, random: () => 0.5
  });
  outboxes.push(outbox);
  return { outbox, delivered, failed };
}

const waitFor = async (check: () => boolean, ms = 2_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe('persistent intake outbox', () => {
  it('writes the item to disk before returning, and deletes it once delivered', async () => {
    const dir = tempDir();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = harness(dir, async () => { await gate; return { ticketId: 'T-1' }; });
    const item = h.outbox.enqueue({ kind: 'guest_case', body: { extractionId: 'x' }, meta: { sessionId: 'ses_1', proposalId: 'prp_1' } });
    const file = join(dir, `${item.id}.json`);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ id: item.id, kind: 'guest_case', meta: { proposalId: 'prp_1' } });
    release();
    await waitFor(() => h.delivered.length === 1);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('retries with exponential backoff while the API is down, then delivers', async () => {
    let calls = 0;
    const times: number[] = [];
    const h = harness(tempDir(), async () => {
      times.push(Date.now());
      calls += 1;
      if (calls < 4) throw new Transient('503');
      return { ok: true };
    });
    h.outbox.enqueue({ kind: 'intent', body: {}, meta: { sessionId: 'ses_1' } });
    await waitFor(() => h.delivered.length === 1);
    expect(calls).toBe(4);
    expect(h.failed.map(f => f.willRetry)).toEqual([true, true, true]);
    expect(h.failed.map(f => f.item.attempts)).toEqual([1, 2, 3]);
    // 10 ms, 20 ms, 40 ms (capped): each wait is at least as long as the one before.
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(gaps[1]!).toBeGreaterThanOrEqual(gaps[0]! - 2);
  });

  it('moves an item the API refuses for good to failed/ and stops retrying it', async () => {
    const dir = tempDir();
    const h = harness(dir, async () => { throw new Error('422 GUEST_CONFIRMATION_REQUIRED'); });
    const item = h.outbox.enqueue({ kind: 'guest_case', body: {}, meta: { sessionId: 'ses_1' } });
    await waitFor(() => h.failed.length === 1);
    expect(h.failed[0]!.willRetry).toBe(false);
    expect(h.outbox.size()).toBe(0);
    expect(existsSync(join(dir, `${item.id}.json`))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'failed', `${item.id}.json`), 'utf8')).lastError).toContain('422');
  });

  it('survives a restart: pending items are reloaded from disk and delivered by the next process', async () => {
    const dir = tempDir();
    const first = harness(dir, async () => { throw new Transient('down'); });
    first.outbox.enqueue({ kind: 'guest_case', body: { n: 1 }, meta: { sessionId: 'ses_1', proposalId: 'prp_9' } });
    await waitFor(() => first.failed.length >= 1);
    await first.outbox.close();
    // Garbage from a crash next to a real item is set aside, never delivered.
    writeFileSync(join(dir, 'obx_brokenbrokenbroken.json'), '{"id": "obx_brok');
    const second = harness(dir, async item => ({ echoed: item.body }));
    expect(second.outbox.size()).toBe(1);
    second.outbox.kick();
    await waitFor(() => second.delivered.length === 1);
    expect(second.delivered[0]!.meta).toEqual({ sessionId: 'ses_1', proposalId: 'prp_9' });
    expect(second.delivered[0]!.attempts).toBeGreaterThanOrEqual(1);
    expect(readdirSync(join(dir, 'corrupt'))).toEqual(['obx_brokenbrokenbroken.json']);
  });

  it('coalesces conversation upserts: only the newest pending one per conversation is sent', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const bodies: unknown[] = [];
    const h = harness(tempDir(), async item => { bodies.push(item.body); if (bodies.length === 1) await gate; return {}; });
    h.outbox.enqueue({ kind: 'conversation', body: { v: 1 }, meta: { sessionId: 's' }, coalesceKey: 'conversation:s' });
    await waitFor(() => bodies.length === 1);
    h.outbox.enqueue({ kind: 'conversation', body: { v: 2 }, meta: { sessionId: 's' }, coalesceKey: 'conversation:s' });
    h.outbox.enqueue({ kind: 'conversation', body: { v: 3 }, meta: { sessionId: 's' }, coalesceKey: 'conversation:s' });
    release();
    await waitFor(() => bodies.length === 2 && h.outbox.size() === 0);
    expect(bodies).toEqual([{ v: 1 }, { v: 3 }]);
  });
});
