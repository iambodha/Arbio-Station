import { createContext, useContext } from 'react';
import type { StaffActorView } from '@arbio-station/api-client';
import type { TeamId } from '@arbio-station/tickets';

export interface Session {
  readonly staffId: string;
  readonly name: string;
  readonly email: string | null;
  readonly team: TeamId;
  readonly roles: readonly string[];
  readonly lead: boolean;
  readonly signOut: () => void;
}

export const SessionCtx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('useSession outside the signed-in app');
  return s;
}

export const initials = (name: string): string =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** `/me` → session. `name` and `email` are in the actor since v1 (CONTRACTS.md §2). */
export function toSession(actor: StaffActorView, signOut: () => void): Session {
  const name = typeof actor.name === 'string' && actor.name ? actor.name : actor.staffId;
  const email = typeof actor.email === 'string' ? actor.email : null;
  const roles = actor.roles ?? [];
  return { staffId: actor.staffId, name, email, team: actor.team, roles, lead: roles.includes('lead'), signOut };
}
