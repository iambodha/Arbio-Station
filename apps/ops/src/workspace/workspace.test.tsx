// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import type { TicketDetail } from '@arbio-station/api-client';
import { apiError, detail, fakeApi, json, signedIn } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';

beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:fake';
  URL.revokeObjectURL ??= () => undefined;
});

function setup(d: TicketDetail = detail()) {
  const api = fakeApi();
  signedIn(api);
  let current = d;
  api.on('GET', '/tickets/cas-000000000001/detail', () => ({ body: current }));
  return { api, set: (next: TicketDetail) => (current = next) };
}

describe('ticket workspace', () => {
  it('shows summary, priority reasons, next actor, guest and timeline', async () => {
    const { api } = setup();
    renderApp('/tickets/cas-000000000001', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'No hot water' })).toBeTruthy();
    expect(screen.getByText('The guest reports no hot water since this morning.')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Priority because' })).getByText('Guest in the flat')).toBeTruthy();
    expect(screen.getAllByText('Contact the guest').length).toBeGreaterThan(0);
    expect(screen.getByRole('article', { name: 'Lena Kraus' })).toBeTruthy();
    expect(screen.getByText('lena@example.test')).toBeTruthy();
    expect(screen.getByText('Status changed from Open to In progress')).toBeTruthy();
    // Copilot is hidden: there is no backend for it in v1.
    expect(screen.queryByText(/copilot/i)).toBeNull();
  });

  it('buttons follow allowedCommands; claim posts and refetches', async () => {
    const { api, set } = setup();
    api.on('POST', '/tickets/cas-000000000001/claim', () => {
      set(detail({ allowedCommands: ['release', 'note'] }, { assignee: { staffId: 'stf-anna', name: 'Anna Berg' } }));
      return { body: { ticketId: 'cas-000000000001', nextActor: null, events: ['TicketClaimed'] } };
    });
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'No hot water' });
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept handover' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Claim' }));
    expect(await screen.findByRole('button', { name: 'Release' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Claim' })).toBeNull();
    expect(api.called('POST', '/tickets/cas-000000000001/claim')).toHaveLength(1);
  });

  it('close shows the blockers from a 409', async () => {
    const { api } = setup();
    api.on('POST', '/tickets/cas-000000000001/status', apiError(409, 'INVALID_TRANSITION', 'Close guards failed', ['Subticket "Call technician" is still open', { code: 'pending_action', message: 'Refund is not executed' }]));
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Close ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'Close ticket' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Fixed on site');
    await user.click(within(dialog).getByRole('button', { name: 'Close ticket' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('cannot be closed yet');
    expect(alert.textContent).toContain('Subticket "Call technician" is still open');
    expect(alert.textContent).toContain('Refund is not executed');
    expect(api.called('POST', '/tickets/cas-000000000001/status')[0]?.body).toEqual({ to: 'closed', reason: 'Fixed on site' });
  });

  it('status menu offers allowedStatuses only', async () => {
    const { api } = setup();
    api.on('POST', '/tickets/cas-000000000001/status', { body: { ticketId: 'cas-000000000001', nextActor: null, events: [] } });
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change status' });
    const options = within(dialog).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['In progress', 'Waiting on guest']);
    await user.selectOptions(within(dialog).getByLabelText('New status'), 'waiting_on_guest');
    await user.type(within(dialog).getByLabelText('Reason'), 'Asked for a photo');
    await user.click(within(dialog).getByRole('button', { name: 'Change status' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.called('POST', '/tickets/cas-000000000001/status')[0]?.body).toEqual({ to: 'waiting_on_guest', reason: 'Asked for a photo' });
  });

  it('hand over with the directory picker', async () => {
    const { api } = setup();
    api.on('POST', '/tickets/cas-000000000001/handover', { body: { ticketId: 'cas-000000000001', nextActor: null, events: [] } });
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Hand over' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hand over' });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Property Management DE' })).toBeTruthy());
    await user.selectOptions(within(dialog).getByLabelText('To team'), 'property_management_de');
    await user.selectOptions(within(dialog).getByLabelText('To a person (optional)'), 'stf-max');
    await user.type(within(dialog).getByLabelText('Reason'), 'Needs a technician');
    await user.click(within(dialog).getByRole('button', { name: 'Hand over' }));
    await waitFor(() => expect(api.called('POST', '/tickets/cas-000000000001/handover')).toHaveLength(1));
    expect(api.called('POST', '/tickets/cas-000000000001/handover')[0]?.body).toEqual({ toTeam: 'property_management_de', toAssignee: 'stf-max', reason: 'Needs a technician' });
  });

  it('adds an internal note', async () => {
    const { api } = setup();
    api.on('POST', '/tickets/cas-000000000001/notes', { body: { ticketId: 'cas-000000000001', nextActor: null, events: ['InternalNoteAdded'] } });
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: 'Internal note' }), 'Called the guest, no answer.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(api.called('POST', '/tickets/cas-000000000001/notes')).toHaveLength(1));
    expect(api.called('POST', '/tickets/cas-000000000001/notes')[0]?.body).toEqual({ text: 'Called the guest, no answer.' });
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Internal note' }) as HTMLTextAreaElement).value).toBe(''));
  });

  it('executes an executable action', async () => {
    const { api } = setup(
      detail({
        actions: [
          { actionId: 'act-1', type: 'send_backup_key_code', label: 'Send backup key code', state: 'approved', tier: 'one_tap', amountEur: null, proposedAt: '2026-11-28T08:00:00Z', decidedAt: '2026-11-28T08:05:00Z', executedAt: null, executable: true },
          { actionId: 'act-2', type: 'refund', label: 'Refund one night', state: 'proposed', tier: 'human_only', amountEur: 120, proposedAt: '2026-11-28T08:00:00Z', decidedAt: null, executedAt: null, executable: false },
        ],
      }),
    );
    api.on('POST', '/tickets/cas-000000000001/actions/act-1/execute', { body: { ticketId: 'cas-000000000001', nextActor: null, events: [] } });
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    const buttons = await screen.findAllByRole('button', { name: 'Execute' });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0] as HTMLElement);
    await waitFor(() => expect(api.called('POST', '/tickets/cas-000000000001/actions/act-1/execute')).toHaveLength(1));
  });

  it('photos load with the staff session; transcripts open with the recording', async () => {
    const { api } = setup(
      detail({
        attachments: [{ attachmentId: 'att-1', ticketId: 'cas-000000000001', kind: 'photo', contentType: 'image/jpeg', sizeBytes: 2048, fileName: 'boiler.jpg', url: '/attachments/att-1', uploadedBy: { type: 'guest', id: 'rsv-1', name: 'Lena' }, uploadedAt: '2026-11-28T08:01:00Z' }],
        conversations: [{ conversationId: 'cnv-1', channel: 'voice', status: 'ended', reservationId: 'rsv-1', unitId: 'unit-1', guestName: 'Lena', language: 'de', startedAt: '2026-11-28T07:55:00Z', endedAt: '2026-11-28T08:00:00Z', summary: 'No hot water since 6am.', ticketIds: ['cas-000000000001'], handledBy: { kind: 'ai' } }],
      }),
    );
    api.on('GET', '/attachments/att-1', () => new Response(new Blob(['jpg']), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    api.on('GET', '/conversations/cnv-1', {
      body: {
        conversationId: 'cnv-1', channel: 'voice', status: 'ended', reservationId: 'rsv-1', unitId: 'unit-1', guestName: 'Lena', language: 'de', startedAt: '2026-11-28T07:55:00Z', endedAt: '2026-11-28T08:00:00Z', summary: 'No hot water since 6am.', ticketIds: ['cas-000000000001'], handledBy: { kind: 'ai' },
        recordingUrl: '/conversations/cnv-1/recording',
        turns: [
          { id: 't1', at: '2026-11-28T07:55:10Z', speaker: 'guest', speakerName: null, text: 'There is no hot water.', originalText: 'Es gibt kein warmes Wasser.', language: 'de' },
          { id: 't2', at: '2026-11-28T07:55:20Z', speaker: 'station', speakerName: null, text: 'I am sorry. Shall I send this to the Arbio team?', originalText: null, language: 'en' },
        ],
      },
    });
    api.on('GET', '/conversations/cnv-1/recording', () => new Response(new Blob(['wav']), { status: 200, headers: { 'content-type': 'audio/wav' } }));
    renderApp('/tickets/cas-000000000001', api);
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'No hot water' });
    await waitFor(() => expect(api.called('GET', '/attachments/att-1')).toHaveLength(1));
    expect(api.calls.find((c) => c.path === '/attachments/att-1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Read transcript' }));
    const dialog = await screen.findByRole('dialog', { name: 'Transcript' });
    expect(await within(dialog).findByText('There is no hot water.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Show original (de)' }));
    expect(within(dialog).getByText('Es gibt kein warmes Wasser.')).toBeTruthy();
    await waitFor(() => expect(within(dialog).getByLabelText('Recording')).toBeTruthy());
  });

  it('refetches when a notice touches this ticket, not for others', async () => {
    const { api, set } = setup();
    renderApp('/tickets/cas-000000000001', api);
    await screen.findByRole('heading', { level: 1, name: 'No hot water' });
    await api.streamOpen();
    act(() => api.notice({ type: 'StatusChanged', ticketId: 'cas-other' }));
    await new Promise((r) => setTimeout(r, 400));
    expect(api.called('GET', '/tickets/cas-000000000001/detail')).toHaveLength(1);
    set(detail({}, { title: 'No hot water at all' }));
    act(() => api.notice({ type: 'StatusChanged', ticketId: 'cas-000000000001', seq: 2 }));
    expect(await screen.findByRole('heading', { level: 1, name: 'No hot water at all' })).toBeTruthy();
  });

  it('German translates the timeline and keeps the API line', async () => {
    const { api } = setup();
    renderApp('/tickets/cas-000000000001', api, 'de');
    expect(await screen.findByText('Status geändert')).toBeTruthy();
    expect(screen.getByText('Status changed from Open to In progress')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeTruthy();
  });

  it('a missing ticket says so', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/tickets/nope/detail', () => json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404));
    renderApp('/tickets/nope', api);
    expect(await screen.findByRole('heading', { name: 'Ticket not found' })).toBeTruthy();
  });
});
