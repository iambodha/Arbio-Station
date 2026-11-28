import type { ClientCommand } from '@arbio-station/voice-contracts';
import { decodeServerEventFrame, encodeClientCommand } from './protocol';
import type { ConnectionState } from './sessionReducer';
import type { ServerEvent } from '@arbio-station/voice-contracts';

export interface SocketClientCallbacks {
  onEvent: (event: ServerEvent) => void;
  onState: (state: ConnectionState, reconnectAttempt: number) => void;
  onError: (error: { code: string; message: string }) => void;
}

export interface SocketClientOptions {
  url: string;
  token: string;
  reconnect?: boolean;
  maxReconnectDelayMs?: number;
}

/**
 * Typed application WebSocket. The capability token is sent only as the first
 * authenticated command payload, never in the URL. Reconnects create a new transport
 * generation while application sequence/epoch validation remains in session code.
 */
export class ArbioStationSocketClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private generation = 0;
  private intentionallyClosed = false;
  private readonly reconnect: boolean;
  private readonly maxReconnectDelayMs: number;

  constructor(
    private readonly options: SocketClientOptions,
    private readonly callbacks: SocketClientCallbacks
  ) {
    this.reconnect = options.reconnect ?? true;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 8_000;
  }

  connect(): void {
    if (this.intentionallyClosed) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.clearReconnectTimer();
    this.generation += 1;
    const generation = this.generation;
    this.emitState(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.url);
    } catch {
      this.callbacks.onError({ code: 'socket-unavailable', message: 'Could not open the session connection.' });
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (!this.isCurrent(socket, generation)) return;
      this.emitState('authenticating');
      this.sendRaw({ type: 'authenticate', token: this.options.token });
    };

    socket.onmessage = (message) => {
      if (!this.isCurrent(socket, generation) || typeof message.data !== 'string') return;
      const event = decodeServerEventFrame(message.data);
      if (!event) {
        this.callbacks.onError({ code: 'invalid-server-event', message: 'The session connection sent an invalid event.' });
        return;
      }
      if (event.type === 'ready') {
        this.reconnectAttempt = 0;
        this.emitState('connected');
      }
      this.callbacks.onEvent(event);
    };

    socket.onerror = () => {
      if (!this.isCurrent(socket, generation)) return;
      this.callbacks.onError({ code: 'socket-error', message: 'The session connection failed.' });
    };

    socket.onclose = (close) => {
      if (!this.isCurrent(socket, generation)) return;
      this.socket = null;
      if (this.intentionallyClosed) {
        this.emitState('closed');
        return;
      }
      if ([1008, 4001, 4003, 4400, 4401].includes(close.code)) {
        this.callbacks.onError({ code: 'socket-authorization', message: 'The session capability or connection policy was rejected.' });
        this.intentionallyClosed = true;
        this.emitState('disconnected');
        return;
      }
      if (close.code === 4409) {
        this.callbacks.onError({ code: 'socket-replaced', message: 'This participant connection was replaced by a newer browser connection.' });
        this.intentionallyClosed = true;
        this.emitState('disconnected');
        return;
      }
      if (close.code === 4410) {
        this.intentionallyClosed = true;
        this.emitState('closed');
        return;
      }
      this.emitState('disconnected');
      this.scheduleReconnect();
    };
  }

  send(command: ClientCommand): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.intentionallyClosed) return false;
    return this.sendRaw(command);
  }

  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN && !this.intentionallyClosed;
  }

  bufferedAmount(): number {
    return this.socket?.readyState === WebSocket.OPEN ? this.socket.bufferedAmount : 0;
  }

  reconnectNow(): void {
    if (this.intentionallyClosed) return;
    const current = this.socket;
    this.socket = null;
    if (current && current.readyState !== WebSocket.CLOSED) current.close();
    this.reconnectAttempt += 1;
    this.connect();
  }

  close(): void {
    this.intentionallyClosed = true;
    this.generation += 1;
    this.clearReconnectTimer();
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      try {
        socket.close(1000, 'client-closed');
      } catch {
        // close() is best-effort during browser shutdown.
      }
    }
    this.emitState('closed');
  }

  private sendRaw(command: ClientCommand): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(encodeClientCommand(command));
      return true;
    } catch {
      this.callbacks.onError({ code: 'socket-send-failed', message: 'A session command could not be sent.' });
      return false;
    }
  }

  private scheduleReconnect(): void {
    if (!this.reconnect || this.intentionallyClosed) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(this.maxReconnectDelayMs, 500 * 2 ** Math.min(this.reconnectAttempt, 5));
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
    this.emitState('reconnecting');
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private isCurrent(socket: WebSocket, generation: number): boolean {
    return this.socket === socket && this.generation === generation && !this.intentionallyClosed;
  }

  private emitState(state: ConnectionState): void {
    this.callbacks.onState(state, this.reconnectAttempt);
  }
}
