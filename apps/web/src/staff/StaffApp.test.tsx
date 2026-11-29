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

describe('StaffApp Vonage Verify v2 Email 2FA & Step-Up UI', () => {
  it('switches automatically to Vonage Email 2FA when preferredTwoFactorMethod is vonage_email and grants access on verify', async () => {
    mockClient.me
      .mockRejectedValueOnce({ status: 401, type: 'unauthenticated', title: 'Unauthenticated' })
      .mockResolvedValue({
        id: 'lena.hartmann',
        name: 'Lena Hartmann',
        initials: 'LH',
        session: {
          actor: { kind: 'staff', id: 'lena.hartmann', roles: ['lead'] },
          runtime: { mode: 'simulation', demo: false },
        },
      });
    vi.spyOn(staff.auth, 'signIn').mockResolvedValue({
      twoFactorRedirect: true,
      twoFactorMethods: ['vonage_email', 'totp'],
      preferredTwoFactorMethod: 'vonage_email',
    });
    const sendSpy = vi.spyOn(staff.auth, 'sendVonageOtp').mockResolvedValue({
      sent: true,
      channel: 'email',
      maskedTo: 'l***n@a***o.com',
      expiresInSeconds: 300,
      resendAfterSeconds: 60,
      remainingSends: 2,
    });
    const verifySpy = vi.spyOn(staff.auth, 'verifyVonageOtp').mockResolvedValue({
      user: { id: 'u1', email: 'lena@arbio.com', name: 'Lena Hartmann', twoFactorEnabled: true },
    });
    vi.spyOn(staff.auth, 'getSession').mockResolvedValue({ vonage2faEnabled: true });

    render(
      <MemoryRouter initialEntries={['/staff']}>
        <Routes>
          <Route path="/staff" element={<StaffApp />}>
            <Route index element={<div>Operations home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: 'Sign in' });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'lena@arbio.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await screen.findByRole('heading', { name: 'Check your email' });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/l\*\*\*n@a\*\*\*o\.com/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Resend in 60s');

    fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify code' }));

    await waitFor(() => expect(verifySpy).toHaveBeenCalledWith('654321'));
    await screen.findByText('Operations home');

    // Open More tools and exercise in-session Step-Up 2FA
    vi.spyOn(staff.auth, 'sendVonageStepUp').mockResolvedValue({
      sent: true,
      channel: 'email',
      maskedTo: 'l***n@a***o.com',
      expiresInSeconds: 300,
      resendAfterSeconds: 60,
      remainingSends: 2,
    });
    const verifyStepUpSpy = vi.spyOn(staff.auth, 'verifyVonageStepUp').mockResolvedValue({
      verified: true,
      method: 'vonage_email',
      verifiedAt: '2026-11-29T12:00:00.000Z',
      expiresAt: '2026-11-29T12:10:00.000Z',
    });

    fireEvent.click(screen.getByLabelText('More tools'));
    fireEvent.click(await screen.findByText('Re-verify identity via email'));
    const stepInput = await screen.findByLabelText('Step-up 6-digit code');
    fireEvent.change(stepInput, { target: { value: '777888' } });
    fireEvent.click(screen.getByText('Verify'));

    await waitFor(() => expect(verifyStepUpSpy).toHaveBeenCalledWith('777888'));
    await screen.findByText(/Verified until/);
  });
});
