import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  guestCaseSchema,
  kbUpdateDraftSchema,
  parentTicketSchema,
  type GuestCase,
  type KbUpdateDraft,
  type ParentTicket
} from '@arbio-station/voice-contracts';
import {
  TICKET_LIMITS,
  TicketStoreError,
  ticketStoreSnapshotSchema,
  type TicketStoreOptions,
  type TicketStoreSnapshot
} from './types.js';

export const STORE_FILE_NAME = 'tickets-store.json';

function validateAndResolveDataDir(rawDataDir: string): string {
  if (typeof rawDataDir !== 'string' || rawDataDir.includes('\0') || /[\r\n]/.test(rawDataDir)) {
    throw new TicketStoreError(
      'Invalid ticket store dataDir: path must not contain null bytes or control characters',
      'TICKET_STORE_INVALID_PATH',
      400
    );
  }
  const trimmed = rawDataDir.trim();
  if (trimmed.length === 0) {
    throw new TicketStoreError(
      'Invalid ticket store dataDir: path must be a non-empty directory path',
      'TICKET_STORE_INVALID_PATH',
      400
    );
  }
  let resolvedDir: string;
  try {
    resolvedDir = resolve(trimmed);
  } catch (err) {
    throw new TicketStoreError(
      `Invalid ticket store dataDir: ${err instanceof Error ? err.message : String(err)}`,
      'TICKET_STORE_INVALID_PATH',
      400
    );
  }
  if (resolvedDir.includes('\0')) {
    throw new TicketStoreError(
      'Invalid ticket store dataDir: resolved path contains null bytes',
      'TICKET_STORE_INVALID_PATH',
      400
    );
  }
  return resolvedDir;
}

function clampTicketTimeline(ticket: ParentTicket, maxEvents: number): ParentTicket {
  if (ticket.timeline.length <= maxEvents) return ticket;
  const first = ticket.timeline[0];
  if (!first) return ticket;
  const tailCount = Math.max(0, maxEvents - 1);
  const trimmed = tailCount > 0 ? [first, ...ticket.timeline.slice(-tailCount)] : [first];
  return { ...ticket, timeline: trimmed };
}

export class TicketStore {
  private readonly tickets = new Map<string, ParentTicket>();
  private readonly cases = new Map<string, GuestCase>();
  private readonly kbDrafts = new Map<string, KbUpdateDraft>();
  private readonly idempotencyIndex = new Map<string, string>();

  private readonly dataDir?: string;
  private readonly filePath?: string;
  private readonly maxTickets: number;
  private readonly maxCases: number;
  private readonly maxKbDrafts: number;
  private readonly maxEventsPerTicket: number;
  private readonly maxStoreFileBytes: number;
  private readonly warn: (message: string) => void;
  private inTransaction = false;

  constructor(options: TicketStoreOptions = {}) {
    this.maxTickets = Math.min(options.maxTickets ?? TICKET_LIMITS.maxTickets, TICKET_LIMITS.maxTickets);
    this.maxCases = Math.min(options.maxCases ?? TICKET_LIMITS.maxCases, TICKET_LIMITS.maxCases);
    this.maxKbDrafts = Math.min(options.maxKbDrafts ?? TICKET_LIMITS.maxKbDrafts, TICKET_LIMITS.maxKbDrafts);
    this.maxEventsPerTicket = Math.min(
      options.maxEventsPerTicket ?? TICKET_LIMITS.maxEventsPerTicket,
      TICKET_LIMITS.maxEventsPerTicket
    );
    this.maxStoreFileBytes = options.maxStoreFileBytes ?? TICKET_LIMITS.maxStoreFileBytes;
    this.warn = options.warn ?? (() => undefined);

    if (options.dataDir !== undefined) {
      const normalizedDir = validateAndResolveDataDir(options.dataDir);
      const candidateFilePath = resolve(normalizedDir, STORE_FILE_NAME);
      if (dirname(candidateFilePath) !== normalizedDir) {
        throw new TicketStoreError(
          `Invalid ticket store dataDir: store file resolved outside "${normalizedDir}"`,
          'TICKET_STORE_INVALID_PATH',
          400
        );
      }
      this.dataDir = normalizedDir;
      this.filePath = candidateFilePath;
      try {
        mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
      } catch (err) {
        throw new TicketStoreError(
          `Invalid ticket store dataDir "${this.dataDir}": ${err instanceof Error ? err.message : String(err)}`,
          'TICKET_STORE_INVALID_PATH',
          400
        );
      }
      this.reload();
    }
  }

  getFilePath(): string | undefined {
    return this.filePath;
  }

  isPersistent(): boolean {
    return this.filePath !== undefined;
  }

  reload(): void {
    if (!this.filePath || !existsSync(this.filePath)) {
      return;
    }

    const stats = statSync(this.filePath);
    if (stats.size > this.maxStoreFileBytes) {
      throw new TicketStoreError(
        `Ticket store file exceeds max size bound (${stats.size} > ${this.maxStoreFileBytes} bytes)`,
        'TICKET_STORE_OVERSIZE'
      );
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch (err) {
      throw new TicketStoreError(
        `Ticket store JSON is unreadable: ${err instanceof Error ? err.message : String(err)}`,
        'TICKET_STORE_CORRUPT'
      );
    }

    const parsed = ticketStoreSnapshotSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new TicketStoreError(
        `Ticket store failed schema validation on reload: ${parsed.error.issues[0]?.message ?? 'invalid snapshot'}`,
        'TICKET_STORE_INVALID'
      );
    }

    const snapshot = parsed.data;
    if (snapshot.tickets.length > this.maxTickets) {
      throw new TicketStoreError(
        `Ticket store exceeds configured maxTickets (${snapshot.tickets.length} > ${this.maxTickets})`,
        'TICKET_STORE_BOUND_EXCEEDED'
      );
    }
    if (snapshot.cases.length > this.maxCases) {
      throw new TicketStoreError(
        `Ticket store exceeds configured maxCases (${snapshot.cases.length} > ${this.maxCases})`,
        'TICKET_STORE_BOUND_EXCEEDED'
      );
    }
    if (snapshot.kbDrafts.length > this.maxKbDrafts) {
      throw new TicketStoreError(
        `Ticket store exceeds configured maxKbDrafts (${snapshot.kbDrafts.length} > ${this.maxKbDrafts})`,
        'TICKET_STORE_BOUND_EXCEEDED'
      );
    }

    this.tickets.clear();
    this.cases.clear();
    this.kbDrafts.clear();
    this.idempotencyIndex.clear();

    for (const ticket of snapshot.tickets) {
      this.tickets.set(ticket.id, clampTicketTimeline(structuredClone(ticket), this.maxEventsPerTicket));
    }
    for (const guestCase of snapshot.cases) {
      this.cases.set(guestCase.id, structuredClone(guestCase));
    }
    for (const draft of snapshot.kbDrafts) {
      this.kbDrafts.set(draft.id, structuredClone(draft));
    }
    for (const [key, ticketId] of Object.entries(snapshot.idempotencyIndex)) {
      if (this.tickets.has(ticketId)) {
        this.idempotencyIndex.set(key, ticketId);
      } else {
        this.warn(`Dropped orphaned idempotencyKey "${key}" referencing missing ticket "${ticketId}".`);
      }
    }
  }

  runTransaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    try {
      const result = fn();
      this.persist();
      return result;
    } finally {
      this.inTransaction = false;
    }
  }

  getTicket(id: string): ParentTicket | undefined {
    const found = this.tickets.get(id);
    return found ? structuredClone(found) : undefined;
  }

  listTickets(): ParentTicket[] {
    return [...this.tickets.values()].map((t) => structuredClone(t));
  }

  saveTicket(ticket: ParentTicket): ParentTicket {
    const bounded = clampTicketTimeline(structuredClone(ticket), this.maxEventsPerTicket);
    const validated = parentTicketSchema.parse(bounded);

    if (!this.tickets.has(validated.id) && this.tickets.size >= this.maxTickets) {
      this.evictOldestClosedTicket();
    }

    this.tickets.set(validated.id, structuredClone(validated));
    this.persistIfImmediate();
    return structuredClone(validated);
  }

  getCase(id: string): GuestCase | undefined {
    const found = this.cases.get(id);
    return found ? structuredClone(found) : undefined;
  }

  listCases(): GuestCase[] {
    return [...this.cases.values()].map((c) => structuredClone(c));
  }

  saveCase(guestCase: GuestCase): GuestCase {
    const validated = guestCaseSchema.parse(structuredClone(guestCase));

    if (!this.cases.has(validated.id) && this.cases.size >= this.maxCases) {
      this.evictOldestClosedCase();
    }

    this.cases.set(validated.id, structuredClone(validated));
    this.persistIfImmediate();
    return structuredClone(validated);
  }

  getKbDraft(id: string): KbUpdateDraft | undefined {
    const found = this.kbDrafts.get(id);
    return found ? structuredClone(found) : undefined;
  }

  listKbDrafts(): KbUpdateDraft[] {
    return [...this.kbDrafts.values()].map((d) => structuredClone(d));
  }

  saveKbDraft(draft: KbUpdateDraft): KbUpdateDraft {
    const validated = kbUpdateDraftSchema.parse(structuredClone(draft));

    if (!this.kbDrafts.has(validated.id) && this.kbDrafts.size >= this.maxKbDrafts) {
      this.evictOldestDecidedKbDraft();
    }

    this.kbDrafts.set(validated.id, structuredClone(validated));
    this.persistIfImmediate();
    return structuredClone(validated);
  }

  getTicketIdByIdempotencyKey(key: string): string | undefined {
    return this.idempotencyIndex.get(key);
  }

  setIdempotencyKey(key: string, ticketId: string): void {
    if (!key.trim() || !ticketId.trim()) {
      throw new TicketStoreError('Idempotency key and ticketId must be non-empty', 'TICKET_STORE_INVALID', 400);
    }
    this.idempotencyIndex.set(key, ticketId);
    this.persistIfImmediate();
  }

  exportSnapshot(nowIso = new Date().toISOString()): TicketStoreSnapshot {
    const snapshot: TicketStoreSnapshot = {
      version: 1,
      updatedAt: nowIso,
      tickets: [...this.tickets.values()].map((t) => structuredClone(t)),
      cases: [...this.cases.values()].map((c) => structuredClone(c)),
      kbDrafts: [...this.kbDrafts.values()].map((d) => structuredClone(d)),
      idempotencyIndex: Object.fromEntries(this.idempotencyIndex.entries())
    };
    return ticketStoreSnapshotSchema.parse(snapshot);
  }

  clear(): void {
    this.tickets.clear();
    this.cases.clear();
    this.kbDrafts.clear();
    this.idempotencyIndex.clear();
    this.persistIfImmediate();
  }

  private persistIfImmediate(): void {
    if (!this.inTransaction) {
      this.persist();
    }
  }

  private persist(): void {
    if (!this.filePath || !this.dataDir) return;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });

    const snapshot = this.exportSnapshot();
    const serialized = JSON.stringify(snapshot, null, 2);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > this.maxStoreFileBytes) {
      throw new TicketStoreError(
        `Ticket store payload exceeds max size bound (${bytes} > ${this.maxStoreFileBytes} bytes)`,
        'TICKET_STORE_OVERSIZE'
      );
    }

    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, this.filePath);
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Windows NTFS ignores POSIX chmod; ignore cleanly.
      }
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup of temporary file.
      }
      throw new TicketStoreError(
        `Failed to persist ticket store atomically: ${err instanceof Error ? err.message : String(err)}`,
        'TICKET_STORE_WRITE_FAILED'
      );
    }
  }

  private evictOldestClosedTicket(): void {
    const candidates = [...this.tickets.values()]
      .filter((t) => t.status === 'closed' || t.status === 'resolved')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const oldest = candidates[0];
    if (!oldest) {
      throw new TicketStoreError(
        `Ticket store reached maxTickets (${this.maxTickets}) with no resolved/closed tickets available to evict`,
        'TICKET_STORE_CAPACITY',
        507
      );
    }
    this.tickets.delete(oldest.id);
    for (const [key, ticketId] of this.idempotencyIndex.entries()) {
      if (ticketId === oldest.id) this.idempotencyIndex.delete(key);
    }
  }

  private evictOldestClosedCase(): void {
    const candidates = [...this.cases.values()]
      .filter((c) => c.status === 'closed' || c.status === 'answered' || c.status === 'solved-by-guest')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const oldest = candidates[0];
    if (!oldest) {
      throw new TicketStoreError(
        `Ticket store reached maxCases (${this.maxCases}) with no closed cases available to evict`,
        'TICKET_STORE_CAPACITY',
        507
      );
    }
    this.cases.delete(oldest.id);
  }

  private evictOldestDecidedKbDraft(): void {
    const candidates = [...this.kbDrafts.values()]
      .filter((d) => d.status !== 'pending-approval')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const oldest = candidates[0];
    if (!oldest) {
      throw new TicketStoreError(
        `Ticket store reached maxKbDrafts (${this.maxKbDrafts}) with no decided drafts available to evict`,
        'TICKET_STORE_CAPACITY',
        507
      );
    }
    this.kbDrafts.delete(oldest.id);
  }
}
