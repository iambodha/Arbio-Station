import { describe, expect, it } from 'vitest';
import { toQuery } from '@arbio-station/api-client';
import { activeFilters, DEFAULT_QUERY, type ListQuery, parseQuery, serializeQuery, toTicketQuery } from './query';

describe('URL query state', () => {
  it('the default sheet has an empty URL', () => {
    expect(serializeQuery(DEFAULT_QUERY).toString()).toBe('');
    expect(parseQuery(new URLSearchParams(''))).toEqual(DEFAULT_QUERY);
  });

  it('round-trips every field', () => {
    const q: ListQuery = {
      view: 'my_team',
      q: 'boiler',
      status: ['open', 'waiting_on_guest'],
      priority: ['urgent', 'high'],
      team: ['guest_comm_de_at'],
      assignee: ['unassigned', 'stf-anna'],
      buildingId: 'bld-1',
      includeClosed: true,
      sort: 'updatedAt',
      dir: 'asc',
    };
    expect(parseQuery(serializeQuery(q))).toEqual(q);
  });

  it('drops invalid values instead of breaking a shared link', () => {
    const p = parseQuery(new URLSearchParams('view=nope&sort=xyz&pri=P1,urgent,urgent&status=open,bogus&team=pirates&who=<script>,stf-a&building=../x'));
    expect(p.view).toBe('all');
    expect(p.sort).toBeNull();
    expect(p.priority).toEqual(['urgent']);
    expect(p.status).toEqual(['open']);
    expect(p.team).toEqual([]);
    expect(p.assignee).toEqual(['stf-a']);
    expect(p.buildingId).toBeNull();
  });

  it('omits the direction when it is the column default', () => {
    expect(serializeQuery({ ...DEFAULT_QUERY, sort: 'dueAt', dir: 'asc' }).toString()).toBe('sort=dueAt');
    expect(serializeQuery({ ...DEFAULT_QUERY, sort: 'dueAt', dir: 'desc' }).toString()).toBe('sort=dueAt&dir=desc');
    expect(parseQuery(new URLSearchParams('sort=dueAt')).dir).toBe('asc');
  });

  it('counts active filters', () => {
    expect(activeFilters(DEFAULT_QUERY)).toBe(0);
    expect(activeFilters({ ...DEFAULT_QUERY, priority: ['urgent'], includeClosed: true, buildingId: 'b' })).toBe(3);
  });
});

describe('GET /tickets query', () => {
  it('sends only what is set, arrays as repeated keys', () => {
    const q = toTicketQuery({ ...DEFAULT_QUERY, view: 'urgent', q: ' lock ', priority: ['urgent', 'high'] }, 'c2', 50);
    expect(q).toEqual({ view: 'urgent', q: 'lock', priority: ['urgent', 'high'], cursor: 'c2', limit: 50 });
    expect(toQuery(q)).toBe('?view=urgent&q=lock&priority=urgent&priority=high&cursor=c2&limit=50');
  });

  it('asks for closed tickets when a closed status is filtered', () => {
    expect(toTicketQuery({ ...DEFAULT_QUERY, status: ['closed'] }).includeClosed).toBe(true);
    expect(toTicketQuery(DEFAULT_QUERY).includeClosed).toBeUndefined();
  });

  it('leaves sorting to the server by default', () => {
    expect(toTicketQuery(DEFAULT_QUERY).sort).toBeUndefined();
    expect(toTicketQuery({ ...DEFAULT_QUERY, sort: 'priority', dir: 'desc' })).toMatchObject({ sort: 'priority', dir: 'desc' });
  });
});
