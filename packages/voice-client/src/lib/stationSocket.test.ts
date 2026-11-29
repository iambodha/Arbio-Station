import type { ServerEvent } from '@arbio-station/voice-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeStationEventFrame, StationSocketClient } from './stationSocket';
import type { ConnectionState } from './sessionReducer';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(value: string): void {
    this.sent.push(value);
  }
  close(code = 1000): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

const proposal = {
  id: 'prop-1',
  title: 'No hot water',
  summary: 'The shower is cold since this morning.',
  category: 'heating_hot_water',
  status: 'awaiting_confirmation',
  ticketId: null,
  retrying: false,
  updatedAt: '2026-11-28T10:00:00.000Z',
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWebSocket.instances = [];
});

describe('decodeStationEventFrame', () => {
  it('accepts ticket_proposal frames', () => {
    expect(decodeStationEventFrame(JSON.stringify({ type: 'ticket_proposal', proposal }))).toEqual({ type: 'ticket_proposal', proposal });
  });
  it('still decodes existing events and rejects junk', () => {
    expect(decodeStationEventFrame(JSON.stringify({ type: 'stopped', modeEpoch: 2 }))).toEqual({ type: 'stopped', modeEpoch: 2 });
    expect(decodeStationEventFrame('{not json')).toBeNull();
    expect(decodeStationEventFrame(JSON.stringify({ type: 'ticket_proposal', proposal: { ...proposal, status: 'maybe' } }))).toBeNull();
  });
});

describe('StationSocketClient', () => {
  it('authenticates in the first frame, never in the URL, and delivers ticket proposals', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const events: ServerEvent[] = [];
    const states: ConnectionState[] = [];
    const client = new StationSocketClient(
      { url: 'ws://host/voice/api/sessions/s1/socket', token: 'guest-capability-123456' },
      { onEvent: (e) => events.push(e), onState: (s) => states.push(s), onError: () => undefined },
    );
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).not.toContain('guest-capability');
    ws.open();
    expect(JSON.parse(ws.sent[0]!)).toEqual({ type: 'authenticate', token: 'guest-capability-123456' });
    ws.receive({ type: 'ready', role: 'guest', room: { provider: 'local' } });
    ws.receive({ type: 'ticket_proposal', proposal });
    expect(events.map((e) => e.type)).toEqual(['ready', 'ticket_proposal']);
    expect(states).toContain('connected');
    expect(client.send({ type: 'ticket_proposal_answer', proposalId: 'prop-1', confirm: true })).toBe(true);
    expect(JSON.parse(ws.sent[1]!)).toEqual({ type: 'ticket_proposal_answer', proposalId: 'prop-1', confirm: true });
  });

  it('reconnects after a drop but not after an authorization close', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const errors: string[] = [];
    const client = new StationSocketClient(
      { url: 'ws://host/socket', token: 'guest-capability-123456' },
      { onEvent: () => undefined, onState: () => undefined, onError: (e) => errors.push(e.code) },
    );
    client.connect();
    FakeWebSocket.instances[0]!.open();
    FakeWebSocket.instances[0]!.close(1006);
    vi.advanceTimersByTime(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    FakeWebSocket.instances[1]!.open();
    FakeWebSocket.instances[1]!.close(4401);
    vi.advanceTimersByTime(30_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(errors).toContain('socket-authorization');
    expect(client.send({ type: 'stop' })).toBe(false);
  });
});
