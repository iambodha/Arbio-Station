// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, fakeApi, list, ME, row, signedIn } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';

describe('session gate', () => {
  it('login → TOTP → signed in', async () => {
    const api = fakeApi();
    let verified = false;
    api.on('GET', '/me', () => (verified ? { body: ME } : apiError(401, 'UNAUTHENTICATED')));
    api.on('POST', '/auth/sign-in/email', { body: { twoFactorRedirect: true } });
    api.on('POST', '/auth/two-factor/verify-totp', () => {
      verified = true;
      return { body: {} };
    });
    api.on('GET', '/staff/directory', { body: { staff: [], teams: [] } });
    api.on('GET', '/buildings', { body: { buildings: [] } });
    api.on('GET', '/tickets', { body: list([row()]) });
    renderApp('/tickets', api);
    const user = userEvent.setup();

    await screen.findByRole('heading', { name: 'Sign in' });
    await user.type(screen.getByLabelText('Email'), 'anna@arbio.test');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(api.called('POST', '/auth/sign-in/email')[0]?.body).toEqual({ email: 'anna@arbio.test', password: 'correct horse battery' });

    await screen.findByRole('heading', { name: 'Authenticator code' });
    await user.type(screen.getByLabelText('6-digit code'), '12a3456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(api.called('POST', '/auth/two-factor/verify-totp')[0]?.body).toEqual({ code: '123456' });

    expect(await screen.findByRole('link', { name: 'No hot water' })).toBeTruthy();
    expect(screen.getByLabelText('Anna Berg')).toBeTruthy();
  });

  it('a wrong code says so and stays on the TOTP step', async () => {
    const api = fakeApi();
    api.on('GET', '/me', apiError(401, 'UNAUTHENTICATED'));
    api.on('POST', '/auth/sign-in/email', { body: { twoFactorRedirect: true } });
    api.on('POST', '/auth/two-factor/verify-totp', apiError(401, 'INVALID_CODE'));
    renderApp('/', api);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'a@b.c');
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/not right/);
  });

  it('an account without an authenticator gets the setup state', async () => {
    const api = fakeApi();
    api.on('GET', '/me', apiError(403, 'MFA_SETUP_REQUIRED'));
    renderApp('/', api);
    expect(await screen.findByRole('heading', { name: 'Two-factor setup needed' })).toBeTruthy();
  });

  it('an unreachable API is an honest error, not a login screen', async () => {
    const api = fakeApi();
    api.on('GET', '/me', apiError(503, 'UPSTREAM_UNAVAILABLE'));
    renderApp('/', api);
    expect(await screen.findByRole('heading', { name: 'The API is not reachable' })).toBeTruthy();
  });

  it('any 401 later sends the operator back to login', async () => {
    const api = fakeApi();
    signedIn(api);
    let expired = false;
    api.on('GET', '/tickets', () => (expired ? apiError(401, 'UNAUTHENTICATED') : { body: list([row()]) }));
    renderApp('/', api);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'No hot water' });
    expired = true;
    await user.click(screen.getByRole('tab', { name: /Urgent/ }));
    expect(await screen.findByText('Your session has ended. Sign in again.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('signs out', async () => {
    const api = fakeApi();
    signedIn(api);
    api.on('GET', '/tickets', { body: list([]) });
    api.on('POST', '/auth/sign-out', { body: {} });
    renderApp('/', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(api.called('POST', '/auth/sign-out')).toHaveLength(1));
    expect(await screen.findByText('You are signed out.')).toBeTruthy();
  });
});
