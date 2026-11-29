import type { StreamNotice } from '@arbio-station/api-client';

/**
 * Which part of the screen a notice touches. Every screen refetches only what changed:
 * one row, one detail, one conversation or the inbox (docs/product/CONTRACTS.md §6).
 */

export type RowRefresh =
  /** The ticket is on screen: refetch that one row. */
  | { readonly kind: 'row'; readonly ticketId: string }
  /** A ticket we do not show may now match the filters (new ticket): refetch the first page. */
  | { readonly kind: 'page' }
  | { readonly kind: 'none' };

export function planRowRefresh(n: StreamNotice, loaded: ReadonlySet<string>): RowRefresh {
  if (n.resource !== 'ticket' || !n.ticketId) return { kind: 'none' };
  return loaded.has(n.ticketId) ? { kind: 'row', ticketId: n.ticketId } : { kind: 'page' };
}

/** The open ticket (or one of its children or linked conversations) changed. */
export function touchesTicket(
  n: StreamNotice,
  ticketId: string,
  related: { readonly childIds?: Iterable<string>; readonly conversationIds?: Iterable<string> } = {},
): boolean {
  if (n.ticketId === ticketId) return true;
  if (n.ticketId && new Set(related.childIds ?? []).has(n.ticketId)) return true;
  if (n.conversationId && new Set(related.conversationIds ?? []).has(n.conversationId)) return true;
  return false;
}

const INBOX_TYPES = /Proposal|Decision|Action|Card|Approval|Policy/;

/** Decision cards come and go with proposals, actions and decisions, or a policy change. */
export function touchesInbox(n: StreamNotice, cardTicketIds: ReadonlySet<string>): boolean {
  if (n.resource === 'policy') return true;
  if (n.resource !== 'ticket') return false;
  if (INBOX_TYPES.test(n.type)) return true;
  return !!n.ticketId && cardTicketIds.has(n.ticketId);
}

export type ConversationRefresh =
  | { readonly kind: 'one'; readonly conversationId: string }
  | { readonly kind: 'list' }
  | { readonly kind: 'none' };

/** Live list: refetch the one conversation we show, or the list when a new one starts. */
export function planConversationRefresh(n: StreamNotice, shown: ReadonlySet<string>): ConversationRefresh {
  if (n.resource !== 'conversation' || !n.conversationId) return { kind: 'none' };
  return shown.has(n.conversationId) ? { kind: 'one', conversationId: n.conversationId } : { kind: 'list' };
}

/** Buildings show open tickets per building; any ticket change may move a count. */
export const touchesBuildings = (n: StreamNotice): boolean => n.resource === 'ticket' || n.resource === 'station';
