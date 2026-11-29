// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initAuth } from '../auth/session';
import type { ConnectLiveStationOptions } from '../clients/voice';
import { GuestApiError } from '../guest-api/errors';
import type { ConversationEventStreamOptions } from '../guest-api/events';
import type { TurnDraft } from '../guest-api/turns';
import Station, { stationConversationKey } from './Station';

const mocks = vi.hoisted(() => ({
  sendTurn: vi.fn(),
  ensureConversation: vi.fn(),
  uploadPhoto: vi.fn(),
  guestRequest: vi.fn(),
  connectLiveStation: vi.fn(),
  voiceStop: vi.fn(),
  voiceStartTalking: vi.fn(),
  voiceStopTalking: vi.fn(),
  voiceSetLanguage: vi.fn(),
  lastVoiceOpts: null as ConnectLiveStationOptions | null,
  streamCalls: [] as Array<{ conversationId: string; signal: AbortSignal }>,
  queue: [] as unknown[],
  wake: null as null | (() => void),
  emit(frame: unknown) {
    mocks.queue.push(frame);
    const w = mocks.wake;
    mocks.wake = null;
    w?.();
  },
}));

vi.mock('../StayContext', () => ({
  useStay: () => ({
    stay: { id: 'stay-test', reservationId: 'stay-test' },
    reservationId: 'stay-test',
    base: '/s/stay-test',
  }),
}));

vi.mock('../guest-api/turns', async (original) => ({
  ...(await original<typeof import('../guest-api/turns')>()),
  sendTurn: mocks.sendTurn,
  ensureConversation: mocks.ensureConversation,
}));

vi.mock('../guest-api/upload', async (original) => ({
  ...(await original<typeof import('../guest-api/upload')>()),
  uploadPhoto: mocks.uploadPhoto,
}));

vi.mock('../guest-api/http', async (original) => ({
  ...(await original<typeof import('../guest-api/http')>()),
  guestRequest: mocks.guestRequest,
}));

vi.mock('../clients/voice', () => ({
  connectLiveStation: async (opts: ConnectLiveStationOptions) => {
    mocks.lastVoiceOpts = opts;
    return mocks.connectLiveStation(opts);
  },
}));

vi.mock('../guest-api/events', () => ({
  openConversationEventStream: async function* (conversationId: string, options: ConversationEventStreamOptions) {
    mocks.streamCalls.push({ conversationId, signal: options.signal });
    options.onLive?.(true);
    while (!options.signal.aborted) {
      if (mocks.queue.length === 0) {
        await new Promise<void>((resolve) => {
          mocks.wake = resolve;
          options.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      while (mocks.queue.length > 0 && !options.signal.aborted) {
        const frame = mocks.queue.shift();
        if (frame) {
          options.onEvent?.(frame as never);
          yield frame as never;
        }
      }
    }
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  initAuth('verified-guest-token');
  mocks.streamCalls.length = 0;
  mocks.queue.length = 0;
  mocks.wake = null;
  mocks.lastVoiceOpts = null;

  mocks.voiceStop.mockResolvedValue(undefined);
  mocks.voiceStartTalking.mockResolvedValue(true);
  mocks.connectLiveStation.mockImplementation(async (opts: ConnectLiveStationOptions) => {
    opts.onStatusChange?.('connecting');
    opts.onStatusChange?.('listening');
    return {
      status: 'listening' as const,
      client: {},
      conversationId: opts.conversationId,
      startTalking: mocks.voiceStartTalking,
      stopTalking: mocks.voiceStopTalking,
      setLanguage: mocks.voiceSetLanguage,
      sendText: vi.fn(),
      stop: mocks.voiceStop,
    };
  });

  mocks.ensureConversation.mockResolvedValue('cnv_test12345');
  mocks.uploadPhoto.mockResolvedValue('att_photo1234');
  mocks.sendTurn.mockResolvedValue({
    kind: 'accepted',
    ack: {
      conversationId: 'cnv_test12345',
      caseIds: ['cas_00000001'],
      acknowledgement: { text: 'I have passed this to the team.', language: 'en' },
    },
  });
  mocks.guestRequest.mockResolvedValue({
    data: [],
    meta: { nextCursor: null, hasMore: false },
  });

  Element.prototype.scrollIntoView = vi.fn();
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:http://localhost/photo-preview');
});

afterEach(() => {
  cleanup();
  initAuth(null);
});

const open = (initialEntry = '/s/stay-test/station') =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Station />
    </MemoryRouter>,
  );

const submitChat = (text = 'The heater is broken') => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
};

describe('Station screen', () => {
  it('restores saved chat after StrictMode aborts the initial mount request', async () => {
    sessionStorage.setItem(stationConversationKey('stay-test'), 'cnv_restore123');
    mocks.guestRequest.mockImplementation(async (_op, _schema, options) => {
      await Promise.resolve();
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      return { data: [{ id: 'trn_restore123', speaker: 'guest', text: { original: 'Please restore my heating report.' }, final: true }], meta: { nextCursor: null, hasMore: false } };
    });
    render(<StrictMode><MemoryRouter><Station /></MemoryRouter></StrictMode>);
    expect(await screen.findByText('Please restore my heating report.')).toBeTruthy();
    expect(screen.getAllByText('Please restore my heating report.')).toHaveLength(1);
  });
  it('BUG-33: deduplicates TurnAck.acknowledgement and SSE response.final/approval/clarification for the same sourceTurnId', async () => {
    mocks.sendTurn.mockImplementation(async (_ref: unknown, draft: TurnDraft) => ({
      kind: 'accepted',
      ack: {
        conversationId: 'cnv_test12345',
        turnId: draft.turnId,
        caseIds: [],
        acknowledgement: { text: 'The Wi-Fi network is Arbio-Guest.', language: 'en' },
      },
    }));

    const view = open();
    submitChat('What is the Wi-Fi network?');

    await screen.findByText('The Wi-Fi network is Arbio-Guest.');
    const sentDraft = mocks.sendTurn.mock.calls[0]![1] as TurnDraft;
    await waitFor(() => expect(mocks.streamCalls.length).toBeGreaterThan(0));

    // Emit response.final referencing the exact same sourceTurnId with identical text
    await act(async () => {
      mocks.emit({
        id: '1',
        type: 'response.final',
        data: {
          sourceTurnId: sentDraft.turnId,
          runId: 'run_1',
          turnId: 'trn_assistant_1',
          text: 'The Wi-Fi network is Arbio-Guest.',
          language: 'en',
          cards: [],
          sourceIds: [],
        },
      });
    });

    // Must render ONLY ONE assistant bubble, not two!
    expect(screen.getAllByText('The Wi-Fi network is Arbio-Guest.')).toHaveLength(1);

    // Replayed SSE frame with same turnId on reconnect is also deduplicated
    await act(async () => {
      mocks.emit({
        id: '2',
        type: 'response.final',
        data: {
          sourceTurnId: sentDraft.turnId,
          runId: 'run_1',
          turnId: 'trn_assistant_1',
          text: 'The Wi-Fi network is Arbio-Guest.',
          language: 'en',
          cards: [],
          sourceIds: [],
        },
      });
    });
    expect(screen.getAllByText('The Wi-Fi network is Arbio-Guest.')).toHaveLength(1);

    view.unmount();
    expect(mocks.streamCalls[0]?.signal.aborted).toBe(true);
  });

  it('BUG-33: replaces generic TurnAck acknowledgement in place when planner emits approval.required + response.final for sourceTurnId, and suppresses null run.failed after confirmation', async () => {
    open();
    submitChat('The heater is broken');

    await screen.findByText('I have passed this to the team.');
    const sentDraft = mocks.sendTurn.mock.calls[0]![1] as TurnDraft;
    await waitFor(() => expect(mocks.streamCalls.length).toBeGreaterThan(0));

    await act(async () => {
      mocks.emit({
        id: '10',
        type: 'case.linked',
        data: { caseId: 'cas_00000001', problemId: null, guestCase: {} },
      });
      mocks.emit({
        id: '11',
        type: 'approval.required',
        data: {
          caseId: 'cas_00000001',
          actionId: 'act_00000001',
          guestSummary: 'A colleague is reviewing this now.',
        },
      });
      mocks.emit({
        id: '12',
        type: 'response.final',
        data: {
          sourceTurnId: sentDraft.turnId,
          runId: 'run_2',
          turnId: 'trn_assistant_2',
          text: 'A colleague is reviewing this now.',
          language: 'en',
          cards: [],
          sourceIds: [],
        },
      });
    });

    // Replaced ack-${turnId} in place AND merged approval.required + response.final into a single bubble
    await waitFor(() => expect(screen.queryByText('I have passed this to the team.')).toBeNull());
    expect(screen.getAllByText('A colleague is reviewing this now.')).toHaveLength(1);

    // Background planner run.failed with guestMessage: null after confirmation MUST NOT show "Not confirmed yet."
    await act(async () => {
      mocks.emit({
        id: '13',
        type: 'run.failed',
        data: {
          sourceTurnId: sentDraft.turnId,
          runId: 'run_3',
          degraded: true,
          guestMessage: null,
        },
      });
    });
    expect(screen.queryByText(/Not confirmed yet/i)).toBeNull();

    // Explicit guestMessage on handoff.required and run.failed still renders honestly
    await act(async () => {
      mocks.emit({
        id: '14',
        type: 'handoff.required',
        data: { guestMessage: 'A colleague will call you.' },
      });
      mocks.emit({
        id: '15',
        type: 'run.failed',
        data: { runId: 'run_4', degraded: true, guestMessage: 'We could not finish processing.' },
      });
    });
    await waitFor(() => expect(screen.getByText('We could not finish processing.')).toBeTruthy());
    expect(screen.getByText('A colleague will call you.')).toBeTruthy();
  });

  it('BUG-07: persists conversationId in sessionStorage across remounts, loads prior turns, and clears stale 404 conversations', async () => {
    const firstMount = open();
    submitChat('Is late checkout available?');
    await screen.findByText('I have passed this to the team.');

    expect(sessionStorage.getItem(stationConversationKey('stay-test'))).toBe('cnv_test12345');
    firstMount.unmount();

    // Navigate Station -> Stay -> Station (remount): should load turns from GET /v1/conversations/:id/turns and open SSE
    mocks.guestRequest.mockResolvedValueOnce({
      data: [
        {
          id: 'trn_prev_guest',
          speaker: 'guest',
          text: { original: 'Is late checkout available?' },
          final: true,
        },
        {
          id: 'trn_prev_asst',
          speaker: 'assistant',
          text: { original: 'I have passed this to the team.' },
          final: true,
        },
      ],
      meta: { nextCursor: null, hasMore: false },
    });

    const secondMount = open();
    await screen.findByText('Is late checkout available?');
    expect(screen.getAllByText('I have passed this to the team.')).toHaveLength(1);
    expect(mocks.guestRequest).toHaveBeenCalledWith(
      'listTurns',
      expect.anything(),
      expect.objectContaining({ params: { conversationId: 'cnv_test12345' } }),
    );
    expect(mocks.streamCalls.at(-1)?.conversationId).toBe('cnv_test12345');
    secondMount.unmount();

    // If GET /turns returns 404 on mount, clear the stored conversationId cleanly
    mocks.guestRequest.mockRejectedValueOnce(
      new GuestApiError({ status: 404, type: 'not_found', operationId: 'listTurns' }),
    );
    const thirdMount = open();
    await waitFor(() => expect(sessionStorage.getItem(stationConversationKey('stay-test'))).toBeNull());
    thirdMount.unmount();
  });

  it('BUG-07: sends non-empty text "[Photo]" with attachmentIds for photo-only turns', async () => {
    const { container } = open();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const photo = new File([new Uint8Array([1, 2, 3, 4])], 'heater.jpg', { type: 'image/jpeg' });

    fireEvent.change(input, { target: { files: [photo] } });

    await waitFor(() => expect(mocks.sendTurn).toHaveBeenCalledOnce());
    const sentDraft = mocks.sendTurn.mock.calls[0]![1] as TurnDraft;
    expect(sentDraft.text).toBe('[Photo]');
    expect(sentDraft.attachmentIds).toEqual(['att_photo1234']);
    expect(sessionStorage.getItem(stationConversationKey('stay-test'))).toBe('cnv_test12345');
  });

  it('wires tap-to-talk to connectLiveStation sharing token, language, and existing conversationId, and handles ?voice=1', async () => {
    sessionStorage.setItem(stationConversationKey('stay-test'), 'cnv_existing99');
    const view = open();

    fireEvent.click(screen.getByRole('button', { name: 'Tap to talk' }));
    await waitFor(() => expect(mocks.connectLiveStation).toHaveBeenCalledOnce());
    expect(mocks.lastVoiceOpts).toMatchObject({
      token: 'verified-guest-token',
      language: 'en',
      conversationId: 'cnv_existing99',
      reservationId: 'stay-test',
    });

    // Spoken transcript arrives via onMessage
    act(() => {
      mocks.lastVoiceOpts?.onMessage?.({
        id: 'spoken-1',
        from: 'guest',
        text: 'It is cold in the bedroom',
        at: '2026-11-29T08:00:00.000Z',
        final: true,
      });
    });
    expect(screen.getByText('It is cold in the bedroom')).toBeTruthy();

    // Toggle mute and back to listening
    fireEvent.click(screen.getByRole('button', { name: /Listening/i }));
    expect(mocks.voiceStopTalking).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Tap to talk' }));
    await waitFor(() => expect(mocks.voiceStartTalking).toHaveBeenCalledOnce());

    view.unmount();
    expect(mocks.voiceStop).toHaveBeenCalled();

    // ?voice=1 auto-attempts voice and falls back to prominent tap-to-speak prompt if browser blocks mic without gesture
    mocks.connectLiveStation.mockImplementationOnce(async (opts: ConnectLiveStationOptions) => {
      opts.onStatusChange?.('connecting');
      opts.onNotice?.('micDenied');
      opts.onStatusChange?.('failed');
      return {
        status: 'failed' as const,
        client: {},
        conversationId: undefined,
        startTalking: mocks.voiceStartTalking,
        stopTalking: mocks.voiceStopTalking,
        setLanguage: mocks.voiceSetLanguage,
        sendText: vi.fn(),
        stop: mocks.voiceStop,
      };
    });

    open('/s/stay-test/station?voice=1');
    await waitFor(() => expect(mocks.connectLiveStation).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Tap to start speaking/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tap to talk' })).toBeTruthy();
  });

  it('shows microphone failure on explicit click while keeping typed messages usable', async () => {
    mocks.connectLiveStation.mockImplementationOnce(async (opts: ConnectLiveStationOptions) => {
      opts.onStatusChange?.('connecting');
      opts.onNotice?.('micDenied');
      opts.onStatusChange?.('failed');
      return {
        status: 'failed' as const,
        client: {},
        conversationId: undefined,
        startTalking: mocks.voiceStartTalking,
        stopTalking: mocks.voiceStopTalking,
        setLanguage: mocks.voiceSetLanguage,
        sendText: vi.fn(),
        stop: mocks.voiceStop,
      };
    });

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Tap to talk' }));
    await screen.findByText(/Allow it in your browser/i);
    expect(screen.getByText(/Live Station isn't available/i)).toBeTruthy();

    submitChat('Still works by typing');
    await screen.findByText('I have passed this to the team.');
  });

  it.each(['pending', 'failed'] as const)('keeps %s outcomes honest', async (kind) => {
    mocks.sendTurn.mockResolvedValueOnce({ kind });
    open();
    submitChat();
    await screen.findByText(kind === 'pending' ? /Not confirmed yet/ : /Not sent/);
    expect(screen.queryByText('I have passed this to the team.')).toBeNull();
  });
});
