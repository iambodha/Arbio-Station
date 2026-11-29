// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import StaffApp, { GuestLinkTool, formatGuestLinkUrl } from './StaffApp';
import { staff } from './api';

const mockClient = vi.hoisted(() => ({
  me: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));

vi.mock('./client', () => ({
  MOCK_MODE: false,
  getClient: () => mockClient,
  resetClient: vi.fn(),
  isProblem: (e: unknown) => typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number',
}));

beforeEach(() => {
  vi.restoreAllMocks();
  mockClient.me.mockReset();
  mockClient.subscribe.mockReturnValue(() => {});
});
afterEach(cleanup);

describe('GuestLinkTool', () => {
  it('formats guest links with #t= hash fragments and never ?t= query params', async () => {
    expect(formatGuestLinkUrl('https://station.arbio.test', 'rsv-1042', 'tok_secret_value_1234567890'))
      .toBe('https://station.arbio.test/s/rsv-1042#t=tok_secret_value_1234567890');

    vi.spyOn(staff, 'guestLink').mockResolvedValue({
      token: 'tok_guest_bearer_9876543210',
      expiresAt: '2026-12-01T12:00:00Z',
    });

    render(<GuestLinkTool />);
    fireEvent.click(screen.getByText('Guest link'));
    fireEvent.change(screen.getByLabelText('Reservation ID'), { target: { value: 'rsv-30418' } });
    fireEvent.click(screen.getByText('Create link'));

    const anchor = await screen.findByRole('link');
    const href = anchor.getAttribute('href') ?? '';
    expect(href).toContain('/s/rsv-30418#t=tok_guest_bearer_9876543210');
    expect(href).not.toContain('?t=');
    const parsed = new URL(href);
    expect(parsed.search).toBe('');
    expect(parsed.hash).toBe('#t=tok_guest_bearer_9876543210');
  });
});

describe('StaffApp 403 access-denied guard', () => {
  it('shows Access denied with a working Sign out button (/v1/auth/sign-out) instead of looping to Login on 403', async () => {
    mockClient.me.mockRejectedValue({
      type: 'insufficient_scope',
      status: 403,
      title: 'Forbidden',
      detail: 'Missing scope: me:read',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );

    render(
      <MemoryRouter initialEntries={['/staff']}>
        <Routes>
          <Route path="/staff" element={<StaffApp />}>
            <Route index element={<div>Operations home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: 'Access denied' });
    expect(screen.getByRole('alert').textContent).toContain('Missing scope: me:read');
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
    expect(String(calledUrl)).toMatch(/\/v1\/auth\/sign-out$/);
    expect(calledInit).toMatchObject({ method: 'POST', credentials: 'include' });
    await screen.findByRole('heading', { name: 'Sign in' });
  });
});
