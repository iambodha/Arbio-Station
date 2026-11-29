// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, fakeApi } from '../test/fakeApi';
import { renderApp } from '../test/renderApp';
import { totpSecret } from './Enroll';

const URI = 'otpauth://totp/Arbio:anna@arbio.test?secret=JBSWY3DPEHPK3PXP&issuer=Arbio';

describe('enrolment /ops/enroll/:token', () => {
  it('info → password → QR → verify → signed in', async () => {
    const api = fakeApi();
    api.on('GET', '/enrollment/tok-1', { body: { email: 'anna@arbio.test', name: 'Anna Berg', expiresAt: '2026-11-29T09:00:00Z' } });
    api.on('POST', '/enrollment/tok-1/password', { body: { totpUri: URI } });
    api.on('POST', '/enrollment/tok-1/verify', { body: { ok: true } });
    renderApp('/enroll/tok-1', api);
    const user = userEvent.setup();

    await screen.findByRole('heading', { name: 'Welcome, Anna Berg' });
    const submit = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    await user.type(screen.getByLabelText(/New password/), 'short');
    expect(submit.disabled).toBe(true);
    await user.clear(screen.getByLabelText(/New password/));
    await user.type(screen.getByLabelText(/New password/), 'a long enough secret');
    await user.type(screen.getByLabelText('Repeat password'), 'a long enough secret');
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    expect(api.called('POST', '/enrollment/tok-1/password')[0]?.body).toEqual({ password: 'a long enough secret' });

    await screen.findByRole('heading', { name: 'Scan with your authenticator' });
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    expect(await screen.findByRole('img', { name: 'QR code for your authenticator app' })).toBeTruthy();
    await user.type(screen.getByLabelText('6-digit code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(api.called('POST', '/enrollment/tok-1/verify')[0]?.body).toEqual({ code: '654321' });
    expect(await screen.findByRole('heading', { name: 'You are set up.' })).toBeTruthy();
  });

  it('a used or expired link says so', async () => {
    const api = fakeApi();
    api.on('GET', '/enrollment/old', apiError(404, 'NOT_FOUND'));
    renderApp('/enroll/old', api);
    expect(await screen.findByRole('heading', { name: 'This link does not work any more' })).toBeTruthy();
  });

  it('reads the secret from the otpauth URI', () => {
    expect(totpSecret(URI)).toBe('JBSWY3DPEHPK3PXP');
    expect(totpSecret('nope')).toBeNull();
  });
});
