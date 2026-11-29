// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getAuth } from '../auth/session';
import { readToken } from '../auth/token';
import { stayFixture, ticketFixture, tokenFor } from '../test/fixtures';
import { fakeApi, renderAt, signIn } from '../test/render';

const RID = 'rsv-3eeb36b503f1';
const okStay = () => ({
  'GET /guest/stay': { body: stayFixture({ reservationId: RID, guest: { firstName: 'Anna' } }) },
  'GET /guest/tickets': { body: { reservationId: RID, tickets: [], backupCodeReady: false } },
  'GET /guest/notifications': { body: { notifications: [] } },
});

describe('entry and the guest link', () => {
  it('without a link: a clean "open the link" screen, and no API call', async () => {
    signIn(null);
    const calls = fakeApi({});
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Open the link from your booking message' })).toBeTruthy();
    expect(screen.getByText(/personal Arbio link is in the message/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  describe('booking reference + last name', () => {
    const fill = (ref: string, name: string) => {
      fireEvent.change(screen.getByLabelText('Booking reference'), { target: { value: ref } });
      fireEvent.change(screen.getByLabelText('Last name'), { target: { value: name } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    };

    it('renders a labelled form with a family-name autocomplete hint', async () => {
      signIn(null);
      fakeApi({});
      renderAt('/');
      expect(await screen.findByLabelText('Booking reference')).toBeTruthy();
      expect(screen.getByLabelText('Last name').getAttribute('autocomplete')).toBe('family-name');
    });

    it('success stores the token like a link does and opens the stay', async () => {
      signIn(null);
      const token = tokenFor(RID);
      const calls = fakeApi({ ...okStay(), 'POST /guest/sessions': { status: 201, body: { reservationId: RID, token } } });
      const { router } = renderAt('/');
      await screen.findByLabelText('Booking reference');
      fill(' 5147-351108 ', 'Zielińska');
      expect(await screen.findByRole('heading', { name: /, Anna\.$/ })).toBeTruthy();
      expect(router.state.location.pathname).toBe(`/s/${RID}`);
      expect(readToken()).toBe(token);
      expect(calls.find((c) => c.path === '/guest/sessions')?.body).toEqual({ bookingRef: '5147-351108', lastName: 'Zielińska' });
    });

    it('401 shows one generic message and keeps the form', async () => {
      signIn(null);
      fakeApi({ 'POST /guest/sessions': { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'x' } } } });
      renderAt('/');
      await screen.findByLabelText('Booking reference');
      fill('NOPE', 'Nobody');
      expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't find a booking/);
      expect(readToken()).toBeNull();
      expect(screen.getByLabelText('Last name')).toBeTruthy();
    });

    it('429 says to try again later', async () => {
      signIn(null);
      fakeApi({ 'POST /guest/sessions': { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'x' } } } });
      renderAt('/');
      await screen.findByLabelText('Booking reference');
      fill('NOPE', 'Nobody');
      expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts, try again later');
    });

    it('the expired-link screen offers the form too', async () => {
      signIn(tokenFor(RID));
      fakeApi({ 'GET /guest/stay': { status: 401, body: { error: { code: 'GUEST_TOKEN_EXPIRED', message: 'e' } } } });
      renderAt(`/s/${RID}`);
      expect(await screen.findByLabelText('Booking reference')).toBeTruthy();
    });
  });

  it('a stay URL without a token shows the same screen', async () => {
    signIn(null);
    fakeApi({});
    renderAt(`/s/${RID}`);
    expect(await screen.findByRole('heading', { name: 'Open the link from your booking message' })).toBeTruthy();
  });

  it('with a token: "/" goes to the token\'s stay and loads it with the bearer token', async () => {
    const token = tokenFor(RID);
    signIn(token);
    const calls = fakeApi(okStay());
    const { router } = renderAt('/');
    expect(await screen.findByRole('heading', { name: /, Anna\.$/ })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/s/${RID}`);
    const stay = calls.find((c) => c.path === '/guest/stay');
    expect(stay?.headers.authorization).toBe(`Bearer ${token}`);
  });

  it('a wrong reservation in the path goes to the token\'s own reservation', async () => {
    signIn(tokenFor(RID));
    fakeApi(okStay());
    const { router } = renderAt('/s/rsv-someoneelse1/issues');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${RID}/issues`));
  });

  it('an expired link (401) ends access with a matching line and forgets the token', async () => {
    signIn(tokenFor(RID));
    fakeApi({ 'GET /guest/stay': { status: 401, body: { error: { code: 'GUEST_TOKEN_EXPIRED', message: 'Guest link expired' } } } });
    renderAt(`/s/${RID}`);
    expect(await screen.findByText('This link has expired. Ask the Arbio guest team for a new one.')).toBeTruthy();
    expect(getAuth().token).toBeNull();
    expect(readToken()).toBeNull();
  });

  it('a revoked link (401 later, from any call) ends access too', async () => {
    signIn(tokenFor(RID));
    fakeApi({
      ...okStay(),
      'GET /guest/tickets': { status: 401, body: { error: { code: 'TOKEN_REVOKED', message: 'Guest link revoked' } } },
    });
    renderAt(`/s/${RID}`);
    expect(await screen.findByText('This link no longer works. Ask the Arbio guest team for a new one.')).toBeTruthy();
  });

  it('a server error is an honest error with retry, not a fallback', async () => {
    signIn(tokenFor(RID));
    fakeApi({ 'GET /guest/stay': { status: 503, body: { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'down' } } } });
    renderAt(`/s/${RID}`);
    expect(await screen.findByText("We couldn't load your stay. Check your connection and try again.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('Home shows the action-needed banner from the ticket question', async () => {
    signIn(tokenFor(RID));
    fakeApi({
      ...okStay(),
      'GET /guest/tickets': {
        body: {
          reservationId: RID,
          backupCodeReady: false,
          tickets: [
            ticketFixture({
              ticketId: 'cas-7',
              status: 'fixed_please_confirm',
              question: { kind: 'confirm_fixed', text: 'Is the hot water back?', answers: [{ label: 'Yes, it works', intent: 'guest_reports_fixed' }] },
            }),
          ],
        },
      },
    });
    renderAt(`/s/${RID}`);
    expect(await screen.findByRole('group', { name: 'Is the hot water back?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Yes, it works' })).toBeTruthy();
  });
});
