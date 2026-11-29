import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LIMITS } from './limits';
import { sessionRecordSchema, type SessionRecord } from './records';

export interface SessionPersistence {
  load(): SessionRecord[];
  /**
   * Mark one session dirty (debounced write of that session only). `get` returning undefined
   * means the session was purged and its file should be removed.
   */
  schedule(sessionId: string, get: () => SessionRecord | undefined): void;
  /** Synchronously write any pending state; used at shutdown. */
  flush(): void;
  close(): void;
}

/** Memory-only persistence for tests and ephemeral demos. */
export class MemoryPersistence implements SessionPersistence {
  readonly saved = new Map<string, SessionRecord>();
  writes = 0;
  private readonly pending = new Map<string, () => SessionRecord | undefined>();
  load(): SessionRecord[] { return [...this.saved.values()].map(r => structuredClone(r)); }
  schedule(sessionId: string, get: () => SessionRecord | undefined): void { this.pending.set(sessionId, get); }
  flush(): void {
    for (const [id, get] of this.pending) {
      const record = get();
      if (record) this.saved.set(id, structuredClone(record));
      else this.saved.delete(id);
      this.writes += 1;
    }
    this.pending.clear();
  }
  close(): void { this.flush(); }
}

const SESSION_FILE = /^(ses_[A-Za-z0-9_-]{1,60})\.json$/;
const SESSION_ID = /^ses_[A-Za-z0-9_-]{1,60}$/;
const PERSISTED_REDACTED = '[code withheld]';
const PERSISTED_KEYWORD_CODE = /\b(code|pin|passcode|zugangscode|türcode|keybox|key box|schlüsselbox)\b([^0-9\n]{0,24})(\d[\d\s-]{2,10}\d)/gi;
const PERSISTED_SPOKEN_CODE = /\b(code|pin|passcode|access code|door code)\b([^\n.]{0,24}?)((?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)[\s,-]+){3,}(?:zero|oh|one|two|three|four|five|six|seven|eight|nine))\b/gi;
const PERSISTED_KNOWN_CODES = ['2580', '1938'] as const;

function defaultRedactPersistedText(text: string): string {
  let out = text;
  for (const code of PERSISTED_KNOWN_CODES) {
    const words = ['zero|oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
    const separated = new RegExp(`\\b${[...code].join('[\\s-]*')}\\b`, 'g');
    const spoken = new RegExp(`\\b${[...code].map(digit => `(?:${words[Number(digit)]})`).join('[\\s,-]+')}\\b`, 'gi');
    out = out.replace(separated, PERSISTED_REDACTED).replace(spoken, PERSISTED_REDACTED);
  }
  out = out.replace(PERSISTED_SPOKEN_CODE, (_m, kw: string, gap: string) => `${kw}${gap}${PERSISTED_REDACTED}`);
  return out.replace(PERSISTED_KEYWORD_CODE, (_m, kw: string, gap: string) => `${kw}${gap}${PERSISTED_REDACTED}`);
}

export interface JsonPersistenceOptions {
  debounceMs?: number;
  warn?: (message: string) => void;
  maxFileBytes?: number;
  /** Redacts access/PIN codes before session transcripts, guidance or cards are written to disk. */
  redactText?: (text: string) => string;
}

/**
 * Bounded, fail-safe JSON persistence: one file per session under `<dataDir>/core/sessions`.
 * File names derive only from validated server-generated session IDs. Writes are atomic
 * (tmp + rename), 0600, and touch only dirty sessions. On load, any oversize or invalid file is
 * moved to `<dataDir>/core/rejected/` and never overwritten or deleted; an unreadable store
 * directory throws so the server refuses to start rather than silently starting empty.
 */
export class JsonFilePersistence implements SessionPersistence {
  private readonly root: string;
  private readonly sessionsDir: string;
  private readonly rejectedDir: string;
  private readonly debounceMs: number;
  private readonly warn: (message: string) => void;
  private readonly maxFileBytes: number;
  private readonly redactText: (text: string) => string;
  private timer: NodeJS.Timeout | null = null;
  private readonly pending = new Map<string, () => SessionRecord | undefined>();

  constructor(dataDir: string, options: JsonPersistenceOptions = {}) {
    this.root = resolve(dataDir, 'core');
    this.sessionsDir = join(this.root, 'sessions');
    this.rejectedDir = join(this.root, 'rejected');
    this.debounceMs = options.debounceMs ?? 250;
    this.warn = options.warn ?? (() => undefined);
    this.maxFileBytes = options.maxFileBytes ?? LIMITS.maxSessionFileBytes;
    this.redactText = options.redactText ?? defaultRedactPersistedText;
    for (const dir of [this.root, this.sessionsDir, this.rejectedDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private quarantine(path: string, name: string, why: string): void {
    const target = join(this.rejectedDir, `${name}.${Date.now()}.rejected`);
    try {
      renameSync(path, target);
      this.warn(`Session file rejected (${why}); preserved under core/rejected.`);
    } catch {
      // Left in place: its ID is not loaded, and new IDs are random, so it is never overwritten.
      this.warn(`Session file rejected (${why}); could not move it aside, left untouched.`);
    }
  }

  load(): SessionRecord[] {
    const byId = new Map<string, SessionRecord>();
    // Deliberately not caught: an unreadable directory must stop startup.
    const names = readdirSync(this.sessionsDir);
    for (const name of names) {
      const match = SESSION_FILE.exec(name);
      if (!match) continue;
      const path = join(this.sessionsDir, name);
      try {
        if (statSync(path).size > this.maxFileBytes) { this.quarantine(path, name, 'exceeds size bound'); continue; }
        const parsed = sessionRecordSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
        if (!parsed.success || parsed.data.id !== match[1]) { this.quarantine(path, name, 'failed validation'); continue; }
        byId.set(parsed.data.id, parsed.data as SessionRecord);
      } catch {
        this.quarantine(path, name, 'unreadable');
      }
    }
    return [...byId.values()];
  }

  schedule(sessionId: string, get: () => SessionRecord | undefined): void {
    if (!SESSION_ID.test(sessionId)) return;
    this.pending.set(sessionId, get);
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.debounceMs);
    this.timer.unref();
  }

  private sanitizeRecord(record: SessionRecord): SessionRecord {
    const clip = (value: string, max: number): string => this.redactText(value).slice(0, max);
    const sanitizeCard = (card: SessionRecord['cards'][number]): SessionRecord['cards'][number] => ({
      ...card,
      title: clip(card.title, 500),
      body: clip(card.body, 2_000),
      ...(card.items ? { items: card.items.map(item => clip(item, 500)) } : {}),
    });
    return {
      ...record,
      transcript: record.transcript.map(item => ({ ...item, text: clip(item.text, LIMITS.maxTextLength) })),
      guidance: record.guidance.map(item => ({
        ...item,
        text: clip(item.text, 2_000),
        ...(item.screenCard ? { screenCard: sanitizeCard(item.screenCard) } : {}),
      })),
      cards: record.cards.map(sanitizeCard),
    };
  }

  private write(record: SessionRecord): void {
    if (!SESSION_ID.test(record.id)) return;
    const file = join(this.sessionsDir, `${record.id}.json`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.sanitizeRecord(record)), { mode: 0o600 });
    renameSync(tmp, file);
    chmodSync(file, 0o600);
  }

  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const pending = [...this.pending];
    this.pending.clear();
    for (const [id, get] of pending) {
      try {
        const record = get();
        if (record) this.write(record);
        else {
          const file = join(this.sessionsDir, `${id}.json`);
          if (existsSync(file)) unlinkSync(file);
        }
      } catch {
        this.warn('Session store write failed; durable coverage may be incomplete.');
      }
    }
  }

  close(): void { this.flush(); }
}
