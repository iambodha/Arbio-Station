import { AiStateSchema, CaseStateSchema, PrioritySchema, ProblemCategorySchema } from '@arbio-station/contracts';
import { TERMINAL_STATES, type CaseQuery } from '../types';
import { problem } from './http';

export function toOperationsParams(q: CaseQuery): URLSearchParams {
  const params = new URLSearchParams({ sort: ({ dueAt: 'sla', updatedAt: 'updated' } as Record<string, string>)[q.sort] ?? q.sort, order: q.dir });
  if (q.view === 'resolved') {
    for (const s of q.filters.state?.length ? q.filters.state : TERMINAL_STATES) {
      if (CaseStateSchema.safeParse(s).success) params.append('state', s);
    }
  } else {
    params.set('view', q.view);
    for (const s of q.filters.state ?? []) {
      if (!CaseStateSchema.safeParse(s).success) throw problem(422, 'Choose a canonical case state');
      params.append('state', s);
    }
  }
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
  for (const cat of q.filters.category ?? []) {
    if (!ProblemCategorySchema.safeParse(cat).success) throw problem(422, 'Choose a canonical category');
    params.append('category', cat);
  }
  return params;
}
