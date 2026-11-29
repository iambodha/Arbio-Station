// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, detail, fakeApi, list, row, signedIn } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';

const A = row({ ticketId: 'cas-a', title: 'No hot water' });
const B = row({ ticketId: 'cas-b', title: 'Door code fails', priority: 'urgent' });
const C = row({ ticketId: 'cas-c', title: 'Loud neighbours', priority: 'low' });

function setup(rows = [A, B]) {
  const api = fakeApi();
  signedIn(api);
  api.on('GET', '/tickets', (c) => ({ body: c.query.get('cursor') === 'p2' ? list([C], null, 3) : list(rows, rows.length > 1 ? 'p2' : null, 3) }));
  return api;
}

describe('ticket sheet', () => {
  it('shows server rows with view counts; a view click goes to the server and the URL', async () => {
    const api = setup();
    const { router } = renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    expect(screen.getByRole('link', { name: 'Door code fails' })).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /All/ })).getByText('3')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Waiting on guest/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?view=waiting_on_guest'));
    await waitFor(() => expect(api.called('GET', '/tickets').some((c) => c.query.get('view') === 'waiting_on_guest')).toBe(true));
  });

  it('search is server-side and debounced; "/" focuses it', async () => {
    const api = setup();
    const { router } = renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    const user = userEvent.setup();
    await user.keyboard('/');
    const search = screen.getByRole('searchbox', { name: 'Search tickets' });
    expect(document.activeElement).toBe(search);
    await user.type(search, 'boiler');
    await waitFor(() => expect(api.called('GET', '/tickets').some((c) => c.query.get('q') === 'boiler')).toBe(true));
    expect(router.state.location.search).toBe('?q=boiler');
  });

  it('filters by priority through the URL', async () => {
    const api = setup();
    const { router } = renderApp('/?pri=urgent', api);
    await screen.findByRole('link', { name: 'No hot water' });
    expect(api.called('GET', '/tickets')[0]?.query.getAll('priority')).toEqual(['urgent']);
    expect(router.state.location.search).toBe('?pri=urgent');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Clear filters (1)' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('j/k move the selection and Enter opens the ticket', async () => {
    const api = setup();
    api.on('GET', '/tickets/cas-b/detail', { body: detail({}, { ticketId: 'cas-b', title: 'Door code fails' }) });
    api.on('GET', '/conversations', { body: { data: [], meta: { nextCursor: null, total: 0 } } });
    const { router } = renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    const user = userEvent.setup();
    const current = () => document.querySelector('tr[aria-current="true"]')?.getAttribute('data-ticket');
    expect(current()).toBe('cas-a');
    await user.keyboard('j');
    expect(current()).toBe('cas-b');
    await user.keyboard('k');
    await user.keyboard('j');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/ops/tickets/cas-b'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Door code fails' })).toBeTruthy();
  });

  it('pages with the cursor', async () => {
    const api = setup();
    renderApp('/', api);
    await screen.findByText('2 of 3');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'Loud neighbours' })).toBeTruthy();
    expect(screen.getByText('3 of 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('a notice for a row on screen refetches only that row', async () => {
    const api = setup();
    api.on('GET', '/tickets/cas-a/detail', { body: detail({}, { ticketId: 'cas-a', title: 'No hot water (boiler)', status: 'in_progress' }) });
    renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    await api.streamOpen();
    const pagesBefore = api.called('GET', '/tickets').filter((c) => c.query.get('limit') === '50').length;
    act(() => api.notice({ type: 'StatusChanged', ticketId: 'cas-a', seq: 7 }));
    expect(await screen.findByRole('link', { name: 'No hot water (boiler)' })).toBeTruthy();
    expect(api.called('GET', '/tickets/cas-a/detail')).toHaveLength(1);
    // Counts refresh with limit=1; no full page reload.
    expect(api.called('GET', '/tickets').filter((c) => c.query.get('limit') === '50')).toHaveLength(pagesBefore);
    await waitFor(() => expect(api.called('GET', '/tickets').some((c) => c.query.get('limit') === '1')).toBe(true));
  });

  it('a notice for an unknown ticket refetches the first page (a new ticket appears)', async () => {
    const api = setup([A]);
    renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    await api.streamOpen();
    api.on('GET', '/tickets', { body: list([B, A]) });
    act(() => api.notice({ type: 'CaseOpened', ticketId: 'cas-b' }));
    expect(await screen.findByRole('link', { name: 'Door code fails' })).toBeTruthy();
    expect(api.called('GET', '/tickets/cas-b/detail')).toHaveLength(0);
  });

  it('empty and error states are honest', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/tickets', { body: list([]) });
    renderApp('/', api);
    expect(await screen.findByText('No open tickets.')).toBeTruthy();

    const down = fakeApi();
    signedIn(down);
    down.on('GET', '/tickets', apiError(500, 'INTERNAL', 'boom'));
    renderApp('/?view=urgent', down);
    expect((await screen.findAllByRole('alert')).some((a) => a.textContent?.includes('HTTP 500'))).toBe(true);
  });

  it('"?" opens the shortcut help', async () => {
    const api = setup();
    renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    const user = userEvent.setup();
    await user.keyboard('?');
    const help = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(help).getByText('Create a ticket')).toBeTruthy();
  });

  it('speaks German after the language switch', async () => {
    const api = setup();
    renderApp('/', api);
    await screen.findByRole('link', { name: 'No hot water' });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('button', { name: 'de' })[0] as HTMLElement);
    expect(await screen.findByRole('tab', { name: /Wartet auf Gast/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Neues Ticket/ })).toBeTruthy();
    expect(localStorage.getItem('arbio-ops.locale')).toBe('de');
  });
});
