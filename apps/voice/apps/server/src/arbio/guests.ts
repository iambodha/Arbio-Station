/**
 * Guest-scoped data for each voice session, read from the Arbio API with that session's guest
 * token (`/guest/stay`, `/guest/guide`, `/guest/tickets`, and `/guest/access` only to teach the code
 * guard which codes to withhold). Without a verified guest there is no stay data.
 *
 * The guest token lives in memory only. After a restart the server asks the API for a fresh one
 * through signed intake (`POST /intake/guest-token`) for sessions it had verified before.
 */
import type { GuestGuide, GuestStay, GuestTickets } from '@arbio-station/api-client';
import type { ArbioApi } from './api.ts';
import { isAuthRefusal } from './api.ts';
import type { CodeGuard } from './codeGuard.ts';

export type VerifyResult =
  | { ok: true; stay: GuestStay }
  | { ok: false; reason: 'invalid' | 'unavailable' | 'not_configured' };

interface Cached<T> { value: T; at: number }
interface Entry {
  token: string | null;
  stay?: Cached<GuestStay>;
  guide?: Cached<GuestGuide>;
  tickets?: Cached<GuestTickets>;
  accessLoaded: boolean;
  accessLoading?: Promise<void>;
}

export interface GuestDirectoryOptions {
  api: ArbioApi | null;
  guard: CodeGuard;
  /** The persisted session's verification, for re-issuing a token after a restart. */
  lookup: (sessionId: string) => { reservationId?: string; verification?: 'guest_token'; status: 'active' | 'ended' } | undefined;
  now?: () => number;
  warn?: (message: string) => void;
}

const STAY_TTL_MS = 60_000;
const GUIDE_TTL_MS = 5 * 60_000;
const TICKETS_TTL_MS = 10_000;
const MAX_ENTRIES = 2_000;

export class GuestDirectory {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  constructor(private readonly options: GuestDirectoryOptions) {
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? (() => undefined);
  }

  get configured(): boolean { return this.options.api !== null; }

  /** `GET /guest/stay` with the token: 401/403 means the link is unknown, expired or revoked. */
  async verify(token: string): Promise<VerifyResult> {
    const api = this.options.api;
    if (!api) return { ok: false, reason: 'not_configured' };
    try {
      return { ok: true, stay: await api.guest(token).stay() };
    } catch (error) {
      return { ok: false, reason: isAuthRefusal(error) ? 'invalid' : 'unavailable' };
    }
  }

  /** Binds a verified token to a session and teaches the code guard this guest's secrets. */
  bind(sessionId: string, token: string, stay: GuestStay): void {
    if (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(sessionId, { token, stay: { value: stay, at: this.now() }, accessLoaded: false });
    this.options.guard.registerWifiPassword(sessionId, stay.unit.wifi?.password);
    void this.loadAccessCodes(sessionId);
  }

  forget(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  private entry(sessionId: string): Entry | undefined {
    let entry = this.entries.get(sessionId);
    if (!entry) {
      const record = this.options.lookup(sessionId);
      if (!record || record.verification !== 'guest_token' || !record.reservationId) return undefined;
      entry = { token: null, accessLoaded: false };
      this.entries.set(sessionId, entry);
    }
    return entry;
  }

  /** The session's guest token; re-issued through signed intake after a restart. */
  private async token(sessionId: string, entry: Entry): Promise<string | null> {
    if (entry.token) return entry.token;
    const api = this.options.api;
    const record = this.options.lookup(sessionId);
    if (!api || !record?.reservationId || record.verification !== 'guest_token' || record.status !== 'active') return null;
    try {
      const issued = await api.intake.guestToken({ reservationId: record.reservationId, verification: 'web_guest_token' });
      entry.token = issued.token;
      return entry.token;
    } catch {
      this.warn('Guest token could not be re-issued for a restored session.');
      return null;
    }
  }

  private async read<K extends 'stay' | 'guide' | 'tickets'>(
    sessionId: string,
    key: K,
    ttlMs: number,
    fetcher: (token: string) => Promise<NonNullable<Entry[K]>['value']>
  ): Promise<NonNullable<Entry[K]>['value'] | null> {
    const api = this.options.api;
    const entry = this.entry(sessionId);
    if (!api || !entry) return null;
    const cached = entry[key];
    if (cached && this.now() - cached.at < ttlMs) return cached.value;
    const token = await this.token(sessionId, entry);
    if (!token) return null;
    try {
      const value = await fetcher(token);
      (entry as unknown as Record<string, Cached<unknown>>)[key] = { value, at: this.now() };
      if (key === 'stay') this.options.guard.registerWifiPassword(sessionId, (value as GuestStay).unit.wifi?.password);
      if (!entry.accessLoaded) void this.loadAccessCodes(sessionId);
      return value;
    } catch (error) {
      if (isAuthRefusal(error)) {
        // Revoked or expired: this session no longer has a guest. Stale cache is not served.
        entry.token = null;
        delete entry.stay; delete entry.guide; delete entry.tickets;
      }
      return null;
    }
  }

  stay(sessionId: string): Promise<GuestStay | null> {
    return this.read(sessionId, 'stay', STAY_TTL_MS, token => this.options.api!.guest(token).stay());
  }

  guide(sessionId: string): Promise<GuestGuide | null> {
    return this.read(sessionId, 'guide', GUIDE_TTL_MS, token => this.options.api!.guest(token).guide());
  }

  tickets(sessionId: string): Promise<GuestTickets | null> {
    return this.read(sessionId, 'tickets', TICKETS_TTL_MS, token => this.options.api!.guest(token).tickets());
  }

  /** Drops the cached ticket list (after a ticket was opened from this session). */
  invalidateTickets(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) delete entry.tickets;
  }

  /** Resolves once the guard knows this guest's codes (or the API could not say). Bounded by the API timeout. */
  async guardReady(sessionId: string): Promise<void> {
    const entry = this.entry(sessionId);
    if (!entry || entry.accessLoaded) return;
    await (entry.accessLoading ?? this.loadAccessCodes(sessionId));
  }

  /**
   * Learns the guest's own active codes so the guard can withhold them. The codes are kept only
   * inside the guard; they are never returned, logged or sent anywhere.
   */
  private loadAccessCodes(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.accessLoaded) return Promise.resolve();
    entry.accessLoading ??= this.fetchAccessCodes(sessionId, entry).finally(() => { delete entry.accessLoading; });
    return entry.accessLoading;
  }

  private async fetchAccessCodes(sessionId: string, entry: Entry): Promise<void> {
    const api = this.options.api;
    if (!api) return;
    const token = await this.token(sessionId, entry);
    if (!token) return;
    try {
      const access = await api.guest(token).access();
      this.options.guard.registerCodes(sessionId, access.codes.map(code => code.code));
      entry.accessLoaded = true;
    } catch {
      // Retried on the next successful read; the keyword guard still applies meanwhile.
    }
  }
}
