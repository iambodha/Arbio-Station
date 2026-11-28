import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbioStationSocketClient } from './wsClient';
import type { ConnectionState } from './sessionReducer';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  bufferedAmount = 0;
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
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWebSocket.instances = [];
});

describe('session WebSocket authorization and reconnect behaviour', () => {
  it('authenticates in the first payload without putting the token in the URL and does not reconnect after policy rejection', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const states: ConnectionState[] = [];
    const errors: string[] = [];
    const token = 'dummy-capability-123456';
    const client = new ArbioStationSocketClient(
      { url: 'ws://127.0.0.1/api/sessions/session-fixture/socket', token },
      { onEvent: () => undefined, onState: (state) => states.push(state), onError: (error) => errors.push(error.code) }
    );

    client.connect();
    const socket = FakeWebSocket.instances[0];
    expect(socket?.url).not.toContain(token);
    socket?.open();
    expect(socket?.sent[0]).toBe(JSON.stringify({ type: 'authenticate', token }));

    socket?.close(4401);
    vi.advanceTimersByTime(20_000);
    expect(errors).toContain('socket-authorization');
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(states.at(-1)).toBe('disconnected');
  });

  it('reconnects after an ordinary network close with a fresh transport generation', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const client = new ArbioStationSocketClient(
      { url: 'ws://127.0.0.1/api/sessions/session-fixture/socket', token: 'dummy-capability-123456' },
      { onEvent: () => undefined, onState: () => undefined, onError: () => undefined }
    );

    client.connect();
    FakeWebSocket.instances[0]?.close(1006);
    vi.advanceTimersByTime(1_100);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
    client.close();
  });
});
