import WebSocket from 'ws';

export const WS_OPEN = 1;
export const WS_CLOSING = 2;
export const WS_CLOSED = 3;
export const MAX_WS_BUFFERED_BYTES = 512_000;

export interface WebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  on(event: 'open', listener: () => void): this;
  on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[] | string) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'close', listener: (code: number, reason: Buffer | string) => void): this;
  removeAllListeners?(event?: string): this;
}

export type WebSocketFactory = (
  url: string,
  headers: Record<string, string>
) => WebSocketLike;

export const defaultWebSocketFactory: WebSocketFactory = (url, headers) => {
  const socket = new WebSocket(url, {
    headers,
    handshakeTimeout: 10_000,
    maxPayload: 4 * 1024 * 1024,
  });
  return socket as unknown as WebSocketLike;
};

export function decodeWsMessageData(
  raw: Buffer | ArrayBuffer | Buffer[] | string
): string {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Buffer.isBuffer(raw)) {
    return raw.toString('utf8');
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString('utf8');
  }
  return Buffer.from(raw).toString('utf8');
}
