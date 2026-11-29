/**
 * Persistent intake outbox (docs/product/ARCHITECTURE.md §5, §8). Every write to the Arbio API
 * (guest cases, intents, conversation upserts) goes through here, so a slow or dead API never
 * blocks a conversation and nothing the guest confirmed is lost.
 *
 * - One JSON file per item in `OUTBOX_DIR`, written to a temp file, fsynced, then renamed: a crash
 *   leaves either the old file or the new one, never half a file.
 * - Delivered items are deleted. Items the API refuses for good (validation, conflict) move to
 *   `failed/` for a person to look at. Unreadable files move to `corrupt/`.
 * - Retries back off exponentially (1 s, 2 s, 4 s … capped at 5 min) with jitter.
 * - Items with a `coalesceKey` (conversation upserts) replace an older pending item with the same
 *   key: the newest upsert always carries every turn not yet acknowledged.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export type OutboxKind = 'guest_case' | 'intent' | 'conversation';

export interface OutboxItem<T = unknown> {
  id: string;
  kind: OutboxKind;
  body: T;
  /** Routing for status updates (never sent to the API). */
  meta: { sessionId: string; proposalId?: string };
  coalesceKey?: string;
  createdAt: string;
  attempts: number;
  nextAttemptAt: string;
  lastError?: string;
}

export interface OutboxOptions {
  dir: string;
  /** Sends one item to the API. Throws on failure; `retryable` decides what happens next. */
  deliver: (item: OutboxItem) => Promise<unknown>;
  retryable: (error: unknown) => boolean;
  describe?: (error: unknown) => string;
  onDelivered?: (item: OutboxItem, result: unknown) => void;
  /** `willRetry` false means the item moved to `failed/`. */
  onFailed?: (item: OutboxItem, error: unknown, willRetry: boolean) => void;
  now?: () => number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  warn?: (message: string) => void;
}

const ID = /^obx_[A-Za-z0-9_-]{8,40}$/;
const MAX_ITEMS = 10_000;

export class Outbox {
  private readonly items = new Map<string, OutboxItem>();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly warn: (message: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private kickAgain = false;

  constructor(private readonly options: OutboxOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.warn = options.warn ?? (() => undefined);
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    this.load();
  }

  private file(id: string, sub?: 'failed' | 'corrupt'): string {
    return sub ? join(this.options.dir, sub, `${id}.json`) : join(this.options.dir, `${id}.json`);
  }

  private load(): void {
    for (const name of readdirSync(this.options.dir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      const path = join(this.options.dir, name);
      try {
        const item = JSON.parse(readFileSync(path, 'utf8')) as OutboxItem;
        if (!ID.test(item.id) || item.id !== id || !['guest_case', 'intent', 'conversation'].includes(item.kind)) throw new Error('invalid');
        this.items.set(item.id, item);
      } catch {
        this.moveAside(path, 'corrupt', name);
      }
    }
  }

  private moveAside(path: string, sub: 'failed' | 'corrupt', name: string): void {
    try {
      mkdirSync(join(this.options.dir, sub), { recursive: true, mode: 0o700 });
      renameSync(path, join(this.options.dir, sub, name));
    } catch {
      this.warn(`Outbox: could not move ${sub} item aside.`);
    }
  }

  /** Atomic write: temp file + fsync + rename. */
  private persist(item: OutboxItem): void {
    const path = this.file(item.id);
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify(item));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  }

  private remove(id: string): void {
    try { unlinkSync(this.file(id)); } catch { /* already gone */ }
  }

  /** Persists the item before returning: once this resolves, a crash cannot lose it. */
  enqueue<T>(input: { kind: OutboxKind; body: T; meta: OutboxItem['meta']; coalesceKey?: string }): OutboxItem<T> {
    if (this.items.size >= MAX_ITEMS) throw new Error('outbox full');
    const nowIso = new Date(this.now()).toISOString();
    if (input.coalesceKey) {
      for (const existing of this.items.values()) {
        if (existing.coalesceKey === input.coalesceKey) {
          this.items.delete(existing.id);
          this.remove(existing.id);
        }
      }
    }
    const item: OutboxItem<T> = {
      id: `obx_${randomBytes(12).toString('base64url')}`,
      kind: input.kind,
      body: input.body,
      meta: { ...input.meta },
      ...(input.coalesceKey ? { coalesceKey: input.coalesceKey } : {}),
      createdAt: nowIso,
      attempts: 0,
      nextAttemptAt: nowIso
    };
    this.persist(item);
    this.items.set(item.id, item);
    this.kick();
    return item;
  }

  pending(): OutboxItem[] { return [...this.items.values()]; }
  size(): number { return this.items.size; }

  /** Starts a delivery pass soon (no-op while one is running; it re-checks when done). */
  kick(): void {
    if (this.stopped) return;
    if (this.running) { this.kickAgain = true; return; }
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.kickAgain) { this.kickAgain = false; this.kick(); return; }
      this.schedule();
    });
  }

  /** Resolves when the current delivery pass (if any) is done. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private schedule(): void {
    if (this.stopped || this.items.size === 0) return;
    const next = Math.min(...[...this.items.values()].map(item => Date.parse(item.nextAttemptAt)));
    const delay = Math.max(0, next - this.now());
    this.timer = setTimeout(() => { this.timer = null; this.kick(); }, Math.min(delay, 2_147_000_000));
    this.timer.unref?.();
  }

  private backoff(attempts: number): number {
    const base = this.options.baseDelayMs ?? 1_000;
    const max = this.options.maxDelayMs ?? 300_000;
    const raw = Math.min(max, base * 2 ** Math.max(0, attempts - 1));
    return Math.round(raw * (0.8 + this.random() * 0.4));
  }

  private async drain(): Promise<void> {
    const due = [...this.items.values()]
      .filter(item => Date.parse(item.nextAttemptAt) <= this.now())
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const item of due) {
      if (this.stopped) return;
      if (this.items.get(item.id) !== item) continue; // replaced by a newer coalesced item
      try {
        const result = await this.options.deliver(item);
        if (this.items.get(item.id) === item) { this.items.delete(item.id); this.remove(item.id); }
        try { this.options.onDelivered?.(item, result); } catch { this.warn('Outbox: delivery hook failed.'); }
      } catch (error) {
        const willRetry = this.options.retryable(error);
        item.attempts += 1;
        item.lastError = (this.options.describe?.(error) ?? 'failed').slice(0, 200);
        if (this.items.get(item.id) !== item) continue;
        if (willRetry) {
          item.nextAttemptAt = new Date(this.now() + this.backoff(item.attempts)).toISOString();
          try { this.persist(item); } catch { this.warn('Outbox: could not persist retry state.'); }
        } else {
          this.items.delete(item.id);
          try { this.persist(item); } catch { /* best effort before moving */ }
          if (existsSync(this.file(item.id))) this.moveAside(this.file(item.id), 'failed', `${item.id}.json`);
        }
        try { this.options.onFailed?.(item, error, willRetry); } catch { this.warn('Outbox: failure hook failed.'); }
      }
    }
  }

  /** Stops timers; pending items stay on disk and are retried on the next start. */
  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.idle();
  }
}
