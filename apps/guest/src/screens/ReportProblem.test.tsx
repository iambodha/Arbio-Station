// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeXhr } from '../test/fakeXhr';
import { stayFixture, ticketDetailFixture, tokenFor } from '../test/fixtures';
import { fakeApi, renderAt, signIn } from '../test/render';

const RID = 'rsv-3eeb36b503f1';
const base = {
  'GET /guest/stay': { body: stayFixture({ reservationId: RID }) },
  'GET /guest/tickets': { body: { reservationId: RID, tickets: [], backupCodeReady: false } },
  'GET /guest/notifications': { body: { notifications: [] } },
};
const pickFile = (name: string, type: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File([new Uint8Array(2048)], name, { type })] } });
};

beforeEach(() => {
  FakeXhr.instances = [];
  signIn(tokenFor(RID));
});

describe('report a problem', () => {
  it('category → description → photo upload with progress → POST /guest/reports → the new issue with its real id', async () => {
    const calls = fakeApi({
      ...base,
      'POST /guest/reports': { status: 202, body: { ticketId: 'cas-42', duplicate: false } },
      'GET /guest/tickets/cas-42': { body: ticketDetailFixture({ ticketId: 'cas-42', headline: 'We received your report about the hot water.' }) },
    });
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const { router } = renderAt(`/s/${RID}/issues/new`);

    fireEvent.click(await screen.findByRole('button', { name: 'Heating or hot water' }));
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'The shower is cold since this morning.' } });
    pickFile('shower.jpg', 'image/jpeg');

    const xhr = FakeXhr.instances[0]!;
    expect(xhr.url).toBe('/api/guest/attachments');
    act(() => xhr.progress(1024, 2048));
    expect(screen.getByText('Uploading 50%')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Uploading photos…' }) as HTMLButtonElement).disabled).toBe(true);
    act(() => xhr.respond(201, { attachmentId: 'att-9', url: '/attachments/att-9' }));
    expect(await screen.findByText('Uploaded')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${RID}/issues/cas-42`));
    const report = calls.find((c) => c.method === 'POST' && c.path === '/guest/reports');
    expect(report?.body).toMatchObject({ category: 'heating_hot_water', description: 'The shower is cold since this morning.', attachmentIds: ['att-9'] });
    expect((report?.body as { intentId: string }).intentId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(await screen.findByText('We received your report about the hot water.')).toBeTruthy();
    expect(screen.getByText(/Ticket cas-42/)).toBeTruthy();
  });

  it('a failed upload blocks sending until it is retried or removed; wrong file types are refused', async () => {
    const calls = fakeApi({ ...base, 'POST /guest/reports': { status: 202, body: { ticketId: 'cas-43', duplicate: false } } });
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    renderAt(`/s/${RID}/issues/new?category=water`);
    fireEvent.change(await screen.findByLabelText('What happened?'), { target: { value: 'Leak under the sink' } });

    pickFile('notes.pdf', 'application/pdf');
    expect(screen.getByText('Not a photo we can take (JPEG, PNG, WebP or HEIC).')).toBeTruthy();
    expect(FakeXhr.instances).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.pdf' }));

    pickFile('sink.png', 'image/png');
    act(() => FakeXhr.instances[0]!.fail());
    expect(await screen.findByText("Didn't upload. Check your connection.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(screen.getByText('Remove or retry the photos that did not upload, then send.')).toBeTruthy();
    expect(calls.some((c) => c.path === '/guest/reports')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    act(() => FakeXhr.instances[1]!.respond(201, { attachmentId: 'att-10', url: '/attachments/att-10' }));
    expect(await screen.findByText('Uploaded')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/guest/reports')?.body).toMatchObject({ category: 'water', attachmentIds: ['att-10'] }));
  });

  it('asks for a description, and shows an honest error when the API refuses the report', async () => {
    fakeApi({ ...base, 'POST /guest/reports': { status: 503, body: { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'down' } } } });
    renderAt(`/s/${RID}/issues/new?category=noise`);
    fireEvent.click(await screen.findByRole('button', { name: 'Send report' }));
    expect(screen.getByText('Please tell us in a few words what is wrong.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'Loud music next door' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByText("That didn't go through. Please try again.")).toBeTruthy();
  });
});
