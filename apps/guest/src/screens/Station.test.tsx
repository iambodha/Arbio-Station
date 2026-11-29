// @vitest-environment jsdom
import type { TicketProposal } from '@arbio-station/voice-protocol';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { StationEvent, StationSessionOptions } from '../clients/voice';
import { stayFixture, tokenFor } from '../test/fixtures';
import { fakeApi, renderAt, signIn } from '../test/render';
import { setSessionFactory } from './Station';

const RID = 'rsv-3eeb36b503f1';

/** A session double: the test drives the server side. */
function fakeSession(opts: { connected?: boolean } = {}) {
  const ctl = {
    options: null as StationSessionOptions | null,
    answers: [] as { id: string; confirm: boolean }[],
    texts: [] as string[],
    connected: opts.connected ?? true,
    emit(e: StationEvent) {
      act(() => ctl.options?.onEvent(e));
    },
    proposal(p: Partial<TicketProposal>) {
      ctl.emit({
        type: 'proposal',
        proposal: {
          id: 'prop-1', title: 'No hot water', summary: 'The shower has been cold since this morning.', category: 'heating_hot_water',
          status: 'awaiting_confirmation', ticketId: null, retrying: false, updatedAt: new Date().toISOString(), ...p,
        },
      });
    },
  };
  setSessionFactory((o) => {
    ctl.options = o;
    return {
      start: async () => o.onEvent({ type: 'status', status: { state: 'live' } }),
      stop: async () => {},
      sendText: (t: string) => (ctl.texts.push(t), ctl.connected),
      answerProposal: (id: string, confirm: boolean) => (ctl.answers.push({ id, confirm }), ctl.connected),
      setLanguage: () => {},
      startTalking: () => {},
      stopTalking: () => {},
    };
  });
  return ctl;
}

beforeEach(() => {
  signIn(tokenFor(RID));
  fakeApi({
    'GET /guest/stay': { body: stayFixture({ reservationId: RID }) },
    'GET /guest/tickets': { body: { reservationId: RID, tickets: [], backupCodeReady: false } },
    'GET /guest/notifications': { body: { notifications: [] } },
  });
});

const card = () => within(screen.getByRole('group', { name: 'Ticket for the Arbio team' }));
const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();

describe('Talk to Station: confirm before a ticket', () => {
  it('Send → sending → sent with the real ticket id and a link to the issue', async () => {
    const s = fakeSession();
    renderAt(`/s/${RID}/station`);
    expect(await screen.findByText('Connected')).toBeTruthy();

    s.proposal({});
    expect(screen.getByRole('group', { name: 'Ticket for the Arbio team' })).toBeTruthy();
    expect(screen.getByText('Shall I send this to the Arbio team?')).toBeTruthy();
    expect(screen.getByText('The shower has been cold since this morning.')).toBeTruthy();

    fireEvent.click(card().getByRole('button', { name: 'Send' }));
    expect(s.answers).toEqual([{ id: 'prop-1', confirm: true }]);
    expect((card().getByRole('button', { name: 'Sending your answer…' }) as HTMLButtonElement).disabled).toBe(true);

    s.proposal({ status: 'sending', updatedAt: later(1) });
    expect(screen.getByText('Sending to the Arbio team…')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Ticket for the Arbio team' })).toBeNull();

    s.proposal({ status: 'sent', ticketId: 'cas-77', updatedAt: later(2) });
    expect(screen.getByText('Sent to the Arbio team. Ticket cas-77')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Follow it in Issues' }).getAttribute('href')).toBe(`/s/${RID}/issues/cas-77`);
  });

  it('failed while the outbox retries, then failed for good with a way to report in the app', async () => {
    const s = fakeSession();
    renderAt(`/s/${RID}/station`);
    await screen.findByText('Connected');
    s.proposal({ status: 'failed', retrying: true });
    expect(screen.getByText('Not sent yet. We keep trying and will tell you here.')).toBeTruthy();
    s.proposal({ status: 'failed', retrying: false, updatedAt: later(5) });
    expect(screen.getByText("We couldn't send this.")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Report it in the app instead' }).getAttribute('href')).toBe(`/s/${RID}/issues/new`);
  });

  it('Not now → declined; an older event never overwrites a newer one', async () => {
    const s = fakeSession();
    renderAt(`/s/${RID}/station`);
    await screen.findByText('Connected');
    s.proposal({ updatedAt: later(0) });
    fireEvent.click(card().getByRole('button', { name: 'Not now' }));
    expect(s.answers).toEqual([{ id: 'prop-1', confirm: false }]);
    s.proposal({ status: 'declined', updatedAt: later(3) });
    expect(screen.getByText('Not sent.')).toBeTruthy();
    s.proposal({ status: 'awaiting_confirmation', updatedAt: later(1) });
    expect(screen.getByText('Not sent.')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Ticket for the Arbio team' })).toBeNull();
  });

  it('a tap that cannot reach the server says so and unlocks the buttons', async () => {
    const s = fakeSession({ connected: false });
    renderAt(`/s/${RID}/station`);
    await screen.findByText('Connected');
    s.proposal({});
    fireEvent.click(card().getByRole('button', { name: 'Send' }));
    expect(screen.getByText("Your answer didn't go through. Please try again.")).toBeTruthy();
    expect((card().getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('unavailable (no provider keys): an honest message, ways to report in the app, no chat input', async () => {
    const s = fakeSession();
    renderAt(`/s/${RID}/station`);
    await screen.findByText('Connected');
    s.emit({ type: 'status', status: { state: 'unavailable', reason: 'no_voice' } });
    expect(screen.getByText("Station isn't available right now.")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Report a problem' }).getAttribute('href')).toBe(`/s/${RID}/issues/new`);
    expect(screen.queryByPlaceholderText('Write to Station…')).toBeNull();
  });

  it('typed text is shown at once and sent; replies are labelled as AI', async () => {
    const s = fakeSession();
    renderAt(`/s/${RID}/station`);
    await screen.findByText('Connected');
    fireEvent.change(screen.getByPlaceholderText('Write to Station…'), { target: { value: 'Where is the fuse box?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Where is the fuse box?')).toBeTruthy();
    expect(s.texts).toEqual(['Where is the fuse box?']);
    s.emit({ type: 'message', message: { id: 'm1', from: 'station', text: 'In the hallway cupboard.', at: new Date().toISOString(), final: true } });
    expect(screen.getByText('Station (AI)')).toBeTruthy();
  });
});
