import { AiStateSchema, PrioritySchema } from '@arbio-station/contracts';
import type { CaseQuery } from '../types';
import { problem } from './http';

export function toOperationsParams(q: CaseQuery): URLSearchParams {
  const params = new URLSearchParams({ view: q.view, sort: ({ dueAt: 'sla', updatedAt: 'updated' } as Record<string, string>)[q.sort] ?? q.sort, order: q.dir });
  if (q.search.trim()) params.set('q', q.search.trim());
  if (q.cursor) params.set('cursor', q.cursor);
  for (const id of q.filters.property) params.append('propertyIds', id);
  for (const id of q.filters.assignee) params.append('assigneeIds', id);
  for (const p of q.filters.priority) {
    if (!PrioritySchema.safeParse(p).success) throw problem(422, 'Choose a canonical priority');
    params.append('priority', p);
  }
  for (const state of q.filters.aiState) {
    if (!AiStateSchema.safeParse(state).success) throw problem(422, 'Choose a canonical AI state');
    params.append('aiState', state);
  }
  return params;
}
