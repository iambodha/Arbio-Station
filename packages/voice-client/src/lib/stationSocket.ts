import type { ClientCommand, ServerEvent, TicketProposal } from '@arbio-station/voice-protocol';
import { z } from 'zod';
import { decodeServerEventFrame, encodeClientCommand } from './protocol';
import type { ConnectionState } from './sessionReducer';

/**
 * `ticket_proposal` server event (docs/product/CONTRACTS.md §3b). The voice-protocol type exists,
 * but `decodeServerEventFrame` predates it and drops the frame, so this module adds the schema
 * and a decoder that accepts it on top of every existing event.
 */
export const ticketProposalSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().max(400),
  summary: z.string().max(4000),
  category: z.string().max(80),
  status: z.enum(['awaiting_confirmation', 'sending', 'sent', 'failed', 'declined']),
  ticketId: z.string().min(1).max(200).nullable(),
  retrying: z.boolean(),
  updatedAt: z.string().min(1),
});

const ticketProposalEventSchema = z.object({ type: z.literal('ticket_proposal'), proposal: ticketProposalSchema }).strict();

/** Every event `decodeServerEventFrame` knows, plus `ticket_proposal`. Invalid frames → null. */
export function decodeStationEventFrame(frame: string): ServerEvent | null {
  const base = decodeServerEventFrame(frame);
  if (base) return base;
  try {
    const parsed = ticketProposalEventSchema.safeParse(JSON.parse(frame));
    if (!parsed.success) return null;
    const proposal: TicketProposal = parsed.data.proposal;
    return { type: 'ticket_proposal', proposal };
  } catch {
    return null;
  }
}

export interface StationSocketCallbacks {
  onEvent: (event: ServerEvent) => void;
  onState: (state: ConnectionState, reconnectAttempt: number) => void;
  onError: (error: { code: string; message: string }) => void;
}

export interface StationSocketOptions {
  url: string;
  token: string;
  reconnect?: boolean;
  maxReconnectDelayMs?: number;
  /** Frame decoder; defaults to `decodeStationEventFrame`. */
  decode?: (frame: string) => ServerEvent | null;
}

/** Close codes after which reconnecting cannot help. */
const AUTH_CLOSE = new Set([1008, 4001, 4003, 4400, 4401]);

/**
 * Session WebSocket with the same behaviour as `ArbioStationSocketClient` (token only in the first
 * `authenticate` frame, never the URL; backoff reconnects; terminal close codes), but with a
 * pluggable decoder so newer server events such as `ticket_proposal` reach the caller.
 */
export class StationSocketClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private generation = 0;
  private closed = false;
  private readonly decode: (frame: string) => ServerEvent | null;

  constructor(
    private readonly options: StationSocketOptions,
    private readonly callbacks: StationSocketCallbacks,
  ) {
    this.decode = options.decode ?? decodeStationEventFrame;
  }

  connect(): void {
    if (this.closed) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.clearTimer();
    const generation = ++this.generation;
    this.state(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.url);
    } catch {
      this.callbacks.onError({ code: 'socket-unavailable', message: 'Could not open the session connection.' });
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    const current = () => this.socket === socket && this.generation === generation && !this.closed;

    socket.onopen = () => {
      if (!current()) return;
      this.state('authenticating');
      this.sendRaw({ type: 'authenticate', token: this.options.token });
    };
    socket.onmessage = (message) => {
      if (!current() || typeof message.data !== 'string') return;
      const event = this.decode(message.data);
      if (!event) {
        this.callbacks.onError({ code: 'invalid-server-event', message: 'The session connection sent an invalid event.' });
        return;
      }
      if (event.type === 'ready') {
        this.reconnectAttempt = 0;
        this.state('connected');
      }
      this.callbacks.onEvent(event);
    };
    socket.onerror = () => {
      if (current()) this.callbacks.onError({ code: 'socket-error', message: 'The session connection failed.' });
    };
    socket.onclose = (close) => {
      if (!current()) return;
      this.socket = null;
      if (AUTH_CLOSE.has(close.code)) {
        this.callbacks.onError({ code: 'socket-authorization', message: 'The session capability or connection policy was rejected.' });
        this.closed = true;
        this.state('disconnected');
        return;
      }
      if (close.code === 4409) {
        this.callbacks.onError({ code: 'socket-replaced', message: 'This participant connection was replaced by a newer browser connection.' });
        this.closed = true;
        this.state('disconnected');
        return;
      }
      if (close.code === 4410) {
        this.closed = true;
        this.state('closed');
        return;
      }
      this.state('disconnected');
      this.scheduleReconnect();
    };
  }

  /** False when the socket is not open (the command was not sent). */
  send(command: ClientCommand): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.closed) return false;
    return this.sendRaw(command);
  }

  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN && !this.closed;
  }

  close(): void {
    this.closed = true;
    this.generation += 1;
    this.clearTimer();
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      try {
        socket.close(1000, 'client-closed');
      } catch {
        // best effort during browser shutdown
      }
    }
    this.state('closed');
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
    if (this.options.reconnect === false || this.closed) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(this.options.maxReconnectDelayMs ?? 8_000, 500 * 2 ** Math.min(this.reconnectAttempt, 5));
    this.clearTimer();
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
    this.state('reconnecting');
  }

  private clearTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private state(state: ConnectionState): void {
    this.callbacks.onState(state, this.reconnectAttempt);
  }
}
