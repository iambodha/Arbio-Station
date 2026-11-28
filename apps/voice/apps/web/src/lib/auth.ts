import { roleSchema, type Role } from '@arbio-station/voice-contracts';

export interface AccessReady {
  kind: 'ready';
  sessionId: string;
  role: Role;
  token: string;
}

export interface AccessCreate {
  kind: 'create';
}

export interface AccessInvalid {
  kind: 'invalid';
  reason: string;
  sessionId?: string;
  role?: Role;
}

export type AccessResolution = AccessReady | AccessCreate | AccessInvalid;

export interface AccessInput {
  search: string;
  hash: string;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
}

export function tokenStorageKey(sessionId: string, role: Role): string {
  return `arbio-station.capability.${sessionId}.${role}`;
}

export function rememberToken(storage: Pick<Storage, 'setItem'>, sessionId: string, role: Role, token: string): void {
  try {
    storage.setItem(tokenStorageKey(sessionId, role), token);
  } catch {
    // Session storage can be unavailable in hardened/private browsing contexts. The
    // in-memory fragment token remains usable for this page load; persistence is best-effort.
  }
}

export function readFragmentToken(hash: string): string | null {
  if (!hash.startsWith('#') || hash.length <= 1) return null;
  const fragment = new URLSearchParams(hash.slice(1));
  const token = fragment.get('token');
  return token && token.length >= 16 ? token : null;
}

function parseRole(value: string | null): Role | null {
  if (!value) return null;
  const parsed = roleSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Resolves the fragment capability without ever accepting a query-string token.
 * The returned resolution contains the token in memory only; callers must strip
 * the fragment from the visible URL before starting network or media work.
 */
export function resolveAccess(input: AccessInput): AccessResolution {
  const query = new URLSearchParams(input.search);
  const sessionId = query.get('session')?.trim() ?? '';
  const role = parseRole(query.get('role'));

  if (!sessionId && !role) return { kind: 'create' };
  if (!sessionId || !role) {
    return { kind: 'invalid', reason: 'The link is incomplete. Use a session link supplied by the operator.' };
  }

  const fragmentToken = readFragmentToken(input.hash);
  if (fragmentToken) {
    rememberToken(input.storage, sessionId, role, fragmentToken);
    return { kind: 'ready', sessionId, role, token: fragmentToken };
  }

  let stored: string | null = null;
  try {
    stored = input.storage.getItem(tokenStorageKey(sessionId, role));
  } catch {
    stored = null;
  }
  if (stored && stored.length >= 16) return { kind: 'ready', sessionId, role, token: stored };
  return {
    kind: 'invalid',
    reason: 'This session link is missing its capability token. Ask the operator for a fresh link.',
    sessionId,
    role
  };
}

/** Removes fragment credentials and any query-string token from the visible URL. */
export function stripCredentialsFromUrl(windowLike: Pick<Window, 'location' | 'history'>): void {
  const url = new URL(windowLike.location.href);
  url.hash = '';
  url.searchParams.delete('token');
  windowLike.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

export function resolveBrowserAccess(windowLike: Window): AccessResolution {
  const resolution = resolveAccess({
    search: windowLike.location.search,
    hash: windowLike.location.hash,
    storage: windowLike.sessionStorage
  });
  stripCredentialsFromUrl(windowLike);
  return resolution;
}

function createdLinksStorageKey(sessionId: string): string {
  return `arbio-station.created-links.${sessionId}`;
}

function validCreatedLinks(value: unknown): Record<Role, string> | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<Record<Role, unknown>>;
  if (typeof candidate.guest !== 'string' || typeof candidate.human !== 'string' || typeof candidate.operator !== 'string') return null;
  // Links must keep capabilities in fragments; a query-token link is never replayed.
  for (const link of [candidate.guest, candidate.human, candidate.operator]) {
    try {
      const url = new URL(link);
      if (!url.hash.includes('token=') || url.searchParams.has('token')) return null;
    } catch {
      return null;
    }
  }
  return { guest: candidate.guest, human: candidate.human, operator: candidate.operator };
}

/** Stores creator-only invite links for this tab so an operator reload does not strand participants. */
export function rememberCreatedLinks(storage: Pick<Storage, 'setItem'>, sessionId: string, links: Record<Role, string>): void {
  try {
    storage.setItem(createdLinksStorageKey(sessionId), JSON.stringify(links));
  } catch {
    // Invite persistence is convenient but not required for the current in-memory flow.
  }
}

export function readCreatedLinks(storage: Pick<Storage, 'getItem'>, sessionId: string): Record<Role, string> | null {
  try {
    const raw = storage.getItem(createdLinksStorageKey(sessionId));
    if (!raw) return null;
    return validCreatedLinks(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function buildSessionPath(sessionId: string, role: Role): string {
  return `/?session=${encodeURIComponent(sessionId)}&role=${encodeURIComponent(role)}`;
}
