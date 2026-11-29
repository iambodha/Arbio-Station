import { createHttp, type FetchLike } from '@arbio-station/api-client';
import type { ActionType, DecisionCard } from '@arbio-station/tickets';
import { sessionAwareFetch } from '../api';
import { API_URL } from '../config';

/**
 * Agentic ops v2 shapes (docs/product/AGENTIC_UX.md). They are additive and optional: the API
 * may not send them yet, so every reader falls back to the v1 fields.
 */
export type BasedOnKind = 'unit' | 'reservation' | 'conversation' | 'rule' | 'job' | 'knowledge' | 'occupancy' | 'other';

export interface CardExtras {
  readonly headline?: string;
  readonly why?: string;
  readonly basedOn?: readonly { readonly kind: BasedOnKind; readonly label: string }[];
  readonly suggestedBy?: { readonly kind: 'ai' | 'rules'; readonly model?: string };
  readonly optionLabels?: readonly { readonly id: string; readonly label: string; readonly plain: string }[];
}

export type AgentCard = DecisionCard & CardExtras;

export interface AgentSummary {
  readonly autoHandledToday: number;
  readonly waitingForYou: number;
  readonly confirmedRate7d: number | null;
  readonly proposals7d: number;
  readonly learnedRules: number;
}

export type ActivityKind = 'auto_done' | 'proposed' | 'confirmed' | 'changed' | 'rejected' | 'learned' | 'opened';

export interface ActivityItem {
  readonly id: string;
  readonly at: string;
  readonly ticketId: string | null;
  readonly ticketTitle: string | null;
  readonly kind: ActivityKind;
  readonly text: string;
  readonly actor: { readonly type: 'agent' | 'staff' | 'guest' | 'system'; readonly name: string };
}

// ---- GET /learning (apps/api/src/station/routes.ts, packages/tickets/src/domain/learning.ts) ----

export type ConfigChange =
  | { readonly kind: 'action_tier'; readonly actionType: ActionType; readonly tier: string }
  | { readonly kind: 'default_owner'; readonly category: string; readonly team: string }
  | { readonly kind: 'priority_floor'; readonly category: string; readonly minimum: string }
  | { readonly kind: 'compensation_share'; readonly severity: string; readonly share: number };

export interface RuleSuggestion {
  readonly id: string;
  readonly createdAt: string;
  readonly pattern: { readonly actionType: ActionType | null; readonly correction: string; readonly value: string | null };
  readonly occurrences: number;
  readonly evidence: readonly string[];
  readonly proposedChange: ConfigChange;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly reason: string | null;
  readonly plain?: string;
}

export interface AutonomySuggestion {
  readonly id: string;
  readonly createdAt: string;
  readonly actionType: ActionType;
  readonly currentTier: string;
  readonly acceptanceRate: number;
  readonly decisions: number;
  readonly threshold: number;
  readonly status: 'pending' | 'promoted' | 'dismissed';
  readonly plain?: string;
}

export interface AutonomyStat {
  readonly actionType: ActionType;
  readonly proposals: number;
  readonly acceptedUnchanged: number;
  readonly edited: number;
  readonly rejected: number;
  readonly acceptanceRate: number;
  readonly lastDecisionAt: string | null;
}

export interface PolicyVersion {
  readonly version: number;
  readonly createdAt: string;
  readonly approvedBy: string;
  readonly changes: readonly ConfigChange[];
  readonly reason: string;
  readonly origin: { readonly kind: 'rule_suggestion' | 'autonomy_promotion'; readonly ref: string };
}

export interface LearningView {
  readonly version: number;
  readonly stats: readonly AutonomyStat[];
  readonly suggestions: readonly RuleSuggestion[];
  readonly autonomySuggestions: readonly AutonomySuggestion[];
  readonly policyVersions: readonly PolicyVersion[];
  readonly promoted: readonly ActionType[];
}

const http = createHttp({ baseUrl: API_URL, fetch: sessionAwareFetch((i, init) => globalThis.fetch(i, init)) as FetchLike }, 'include');
const get = async <T>(path: string) => (await http<T>({ method: 'GET', path })).data;
const post = async <T>(path: string, body: unknown = {}) => (await http<T>({ method: 'POST', path, body })).data;
const enc = encodeURIComponent;

/** Small typed helpers for the v2 agent routes (same base URL and cookies as the staff client). */
export const agentApi = {
  summary: () => get<AgentSummary>('/agent/summary'),
  activity: (limit = 30) => get<{ items: ActivityItem[] }>(`/agent/activity?limit=${limit}`),
  learning: () => get<LearningView>('/learning'),
  approveRule: (id: string, reason?: string) => post<unknown>(`/learning/rules/${enc(id)}/approve`, reason ? { reason } : {}),
  rejectRule: (id: string, reason: string) => post<unknown>(`/learning/rules/${enc(id)}/reject`, { reason }),
  promote: (actionType: ActionType, reason: string) => post<unknown>('/learning/promote', { actionType, reason }),
  dismissAutonomy: (id: string, reason: string) => post<unknown>(`/learning/autonomy/${enc(id)}/dismiss`, { reason }),
};
