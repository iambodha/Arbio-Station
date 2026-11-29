// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { DecisionCard } from '@arbio-station/tickets';
import { detail, fakeApi, list, signedIn } from './fakeApi';
import { renderApp } from './renderApp';

const card = (id: string, title: string, priority: DecisionCard['priority'] = 'high'): DecisionCard => ({
  id,
  subject: { kind: 'proposal', proposalId: `p-${id}` },
  ticketId: `cas-${id}`,
  buildingId: null,
  title,
  summary: 'Station proposes this.',
  recommended: { id: 'rec', label: 'Send a technician', tier: 'one_tap', steps: [], consequences: ['The guest is told the time window'] },
  alternatives: [{ id: 'alt', label: 'Ask the guest for a photo', tier: 'one_tap', steps: [], consequences: [] }],
  reasons: [{ code: 'guest_in_flat', text: 'The guest is in the flat', sources: [] }],
  consequences: [],
  deadline: null,
  requiredApprover: { kind: 'team', team: 'guest_comm_de_at' },
  priority,
  createdAt: '2026-11-28T08:00:00Z',
});

const RESERVATION = { reservationId: 'rsv-1', bookingRef: 'HMX123', guestName: 'Lena Kraus', guestLanguage: 'de', unitId: 'unit-1', unitName: 'Mitte 4B', buildingId: 'bld-1', checkIn: '2026-11-27', checkOut: '2026-11-30', status: 'in_house' };

describe('decision inbox', () => {
  it('batch confirm shows each card result, including policy denials', async () => {
    const api = fakeApi();
    signedIn(api);
    let cards = [card('a', 'Technician for the boiler'), card('b', 'Refund one night', 'urgent')];
    api.on('GET', '/inbox', () => ({ body: { cards } }));
    api.on('POST', '/decisions', (c) => {
      cards = [];
      expect(c.body).toEqual({ decisions: [{ cardId: 'b', outcome: 'confirm' }, { cardId: 'a', outcome: 'confirm' }] });
      return {
        status: 207,
        body: {
          results: [
            { cardId: 'a', ok: true, decisionId: 'd1', ticketId: 'cas-a', denials: [] },
            { cardId: 'b', ok: true, decisionId: 'd2', ticketId: 'cas-b', denials: [{ rule: 'finops_limit', reason: 'Refunds above 100 EUR need FinOps' }] },
          ],
        },
      };
    });
    renderApp('/decisions', api);
    const user = userEvent.setup();
    const articles = await screen.findAllByRole('article');
    // urgent first
    expect(articles[0]?.getAttribute('aria-label')).toBe('Refund one night');
    await user.click(screen.getByLabelText('Select all'));
    await user.click(screen.getByRole('button', { name: 'Confirm 2 selected' }));
    const decided = await screen.findByRole('region', { name: 'Decided just now' });
    expect(within(decided).getByText('Needs someone else (finops_limit): Refunds above 100 EUR need FinOps')).toBeTruthy();
    expect(within(decided).getAllByText('Done.')).toHaveLength(2);
    expect(await screen.findByText('Nothing to decide')).toBeTruthy();
  });

  it('reject needs a reason', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/inbox', { body: { cards: [card('a', 'Technician for the boiler')] } });
    api.on('POST', '/decisions', { body: { results: [{ cardId: 'a', ok: false, error: { code: 'FORBIDDEN', message: 'Only the team lead may decide' } }] } });
    renderApp('/decisions', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    const send = screen.getByRole('button', { name: 'Send reject' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await user.type(screen.getByLabelText('Reason (required)'), 'Guest left already');
    await user.click(send);
    expect(await screen.findByText('Only the team lead may decide')).toBeTruthy();
    expect(api.called('POST', '/decisions')[0]?.body).toEqual({ cardId: 'a', outcome: 'reject', reason: 'Guest left already' });
  });

  it('refetches when a proposal notice arrives', async () => {
    const api = fakeApi();
    signedIn(api);
    let cards: DecisionCard[] = [];
    api.on('GET', '/inbox', () => ({ body: { cards } }));
    renderApp('/decisions', api);
    await screen.findByText('Nothing to decide');
    await api.streamOpen();
    cards = [card('n', 'New proposal')];
    act(() => api.notice({ type: 'ProposalRecorded', ticketId: 'cas-n' }));
    expect(await screen.findByRole('article', { name: 'New proposal' })).toBeTruthy();
  });
});

describe('guest links', () => {
  it('find the reservation, mint a link with copy + QR, list and revoke', async () => {
    const api = fakeApi();
    signedIn(api);
    let links = [{ linkId: 'lnk-old', reservationId: 'rsv-1', issuedBy: 'stf-max', issuedAt: '2026-11-26T08:00:00Z', expiresAt: '2026-12-01T08:00:00Z', revokedAt: null as string | null }];
    api.on('GET', '/reservations', (c) => {
      expect(c.query.get('q')).toBe('Lena');
      return { body: { data: [RESERVATION], meta: { nextCursor: null, total: 1 } } };
    });
    api.on('GET', '/guest-links', () => ({ body: { links } }));
    api.on('POST', '/guest-links', (c) => {
      expect(c.body).toEqual({ reservationId: 'rsv-1' });
      links = [{ linkId: 'lnk-new', reservationId: 'rsv-1', issuedBy: 'stf-anna', issuedAt: '2026-11-28T09:00:00Z', expiresAt: '2026-12-01T08:00:00Z', revokedAt: null }, ...links];
      return { status: 201, body: { token: 'tok', url: 'https://station.arbio.test/s/rsv-1#t=tok', expiresAt: '2026-12-01T08:00:00Z' } };
    });
    api.on('POST', '/guest-links/lnk-old/revoke', () => {
      links = links.map((l) => (l.linkId === 'lnk-old' ? { ...l, revokedAt: '2026-11-28T09:05:00Z' } : l));
      return { body: links[1] };
    });
    renderApp('/guest-links', api);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Reservation'), 'Lena');
    await user.click(await screen.findByRole('button', { name: /Lena Kraus/ }));
    expect(await screen.findByText(/Created by Max Roth/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Create guest link' }));
    const url = (await screen.findByLabelText('Guest link')) as HTMLInputElement;
    expect(url.value).toBe('https://station.arbio.test/s/rsv-1#t=tok');
    expect(await screen.findByRole('img', { name: 'QR code of the guest link' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    // user-event installs a clipboard stub on setup.
    expect(await navigator.clipboard.readText()).toBe('https://station.arbio.test/s/rsv-1#t=tok');
    expect(await screen.findByText('Copied.')).toBeTruthy();

    const old = (await screen.findByText(/Created by Max Roth/)).closest('li') as HTMLElement;
    await user.click(within(old).getByRole('button', { name: 'Revoke' }));
    expect(within(old).getByText('The guest loses access at once.')).toBeTruthy();
    await user.click(within(old).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(api.called('POST', '/guest-links/lnk-old/revoke')).toHaveLength(1));
    expect(await screen.findByText('revoked')).toBeTruthy();
  });
});

describe('create a ticket by hand', () => {
  it('reservation search → fields → create → photo upload → opens the ticket', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/tickets', { body: list([]) });
    api.on('GET', '/reservations', { body: { data: [RESERVATION], meta: { nextCursor: null, total: 1 } } });
    api.on('POST', '/tickets', { status: 201, body: { ticketId: 'cas-000000000001' } });
    api.on('POST', '/tickets/cas-000000000001/attachments', (c) => {
      expect(c.headers.get('content-type')).toBe('image/png');
      expect(c.headers.get('x-file-name')).toBe('leak.png');
      return { status: 201, body: {} };
    });
    api.on('GET', '/tickets/cas-000000000001/detail', { body: detail() });
    const { router } = renderApp('/', api);
    const user = userEvent.setup();
    await screen.findByText('No open tickets.');
    await user.keyboard('c');
    const dialog = await screen.findByRole('dialog', { name: 'New ticket' });
    const create = within(dialog).getByRole('button', { name: 'Create ticket' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText('Reservation'), 'HMX');
    await user.click(await within(dialog).findByRole('button', { name: /Lena Kraus/ }));
    await user.type(within(dialog).getByLabelText('Title'), 'Leak under the sink');
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'water');
    await user.selectOptions(within(dialog).getByLabelText('Priority'), 'high');
    await user.type(within(dialog).getByLabelText('Description'), 'Water on the kitchen floor.');
    const file = new File(['png'], 'leak.png', { type: 'image/png' });
    await user.upload(within(dialog).getByLabelText(/Photos or PDF/), file);
    expect(within(dialog).getByText('leak.png')).toBeTruthy();
    await user.click(create);
    await waitFor(() => expect(router.state.location.pathname).toBe('/ops/tickets/cas-000000000001'));
    const body = api.called('POST', '/tickets')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ title: 'Leak under the sink', description: 'Water on the kitchen floor.', category: 'water', priority: 'high', reservationId: 'rsv-1', unitId: 'unit-1' });
    expect(typeof body.requestId).toBe('string');
    expect(api.called('POST', '/tickets/cas-000000000001/attachments')).toHaveLength(1);
  });

  it('refuses a file type the API does not accept', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/tickets', { body: list([]) });
    renderApp('/', api);
    const user = userEvent.setup({ applyAccept: false });
    await user.click(await screen.findByRole('button', { name: /New ticket/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New ticket' });
    await user.upload(within(dialog).getByLabelText(/Photos or PDF/), new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('notes.txt: this file type is not accepted.');
  });
});

describe('buildings', () => {
  it('lists buildings with open and urgent counts', async () => {
    const api = fakeApi();
    signedIn(api);
    const t = { id: 'cas-1', ticketKind: 'case', title: 'Heating down', priority: 'urgent', priorityReasons: [], status: 'open', owningTeam: 'guest_comm_de_at', assignee: null, dueAt: null, nextActor: { kind: 'team', id: 'guest_comm_de_at', team: 'guest_comm_de_at', reason: 'Call BM', dueAt: null, ticketId: 'cas-1' }, unitIds: [] };
    api.on('GET', '/buildings', {
      body: {
        buildings: [{ buildingId: 'bld-1', name: 'Kanalblick', propertyId: 'p', propertyName: 'Kanalblick Haus', city: 'Berlin', units: [], occupancy: { totalUnits: 4, occupiedNow: 3, next7Days: [] }, freeUnitIdsNow: ['u4'], openTickets: { urgent: [t], high: [], medium: [], low: [] }, nextActors: [], generatedAt: '2026-11-28T09:00:00Z' }],
      },
    });
    renderApp('/buildings', api);
    expect(await screen.findByRole('link', { name: 'Kanalblick' })).toBeTruthy();
    expect(screen.getByText('3/4')).toBeTruthy();
  });
});
