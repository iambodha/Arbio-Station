import { Vonage } from '@vonage/server-sdk';
import type { ProviderConfig, Role } from '@arbio-station/voice-contracts';
import {
  ProviderError,
  nonEmpty,
  normalizePemPrivateKey,
  sanitizeErrorMessage,
} from './sanitize.js';

const TOKEN_TTL_SECONDS = 3_600;
const MAX_SESSION_ID_LENGTH = 256;
const MAX_CONNECTION_ID_LENGTH = 256;
const AUDIO_CONNECTOR_TIMEOUT_MS = 8_000;
const AUDIO_DISCONNECT_TIMEOUT_MS = 5_000;

export type VonageAudioConnectorRate = 16000 | 24000;

export interface VonageVideoClientLike {
  createSession(sessionOptions?: {
    archiveMode?: string;
    location?: string;
    mediaMode?: string;
  }): Promise<{ sessionId: string }>;
  generateClientToken(
    sessionId: string,
    tokenOptions?: {
      role?: string;
      data?: string;
      expireTime?: number;
      initialLayoutClassList?: string[];
    }
  ): string;
  connectToWebsocket?(
    sessionId: string,
    clientToken: string,
    config: {
      uri: string;
      streams?: string[];
      headers?: Record<string, string>;
      audioRate?: number;
      bidirectional?: boolean;
    }
  ): Promise<{ id: string; connectionId: string }>;
  disconnectWebsocket?(callId: string): Promise<void>;
}

export interface VonageAudioStreamOptions {
  /** Public wss:// URI pointing to the voice server's authenticated VonageAudioBridge endpoint. */
  wsUri: string;
  /** Native PCM16 rate (defaults to 24000 Hz to match Gradium ASR/TTS with zero resampling). */
  audioRate?: VonageAudioConnectorRate;
  /** Optional participant stream IDs to subscribe to (omit to capture all audio streams in the room). */
  streams?: string[];
  /** Authentication and correlation headers delivered on Vonage's WebSocket handshake. */
  headers?: Record<string, string>;
}

export interface VonageAudioStreamResult {
  readonly id: string;
  readonly connectionId: string;
  readonly audioRate: VonageAudioConnectorRate;
  readonly bidirectional: true;
}

export interface VonageAdapterDeps {
  createVideoClient?: (credentials: {
    applicationId: string;
    privateKey: string;
  }) => VonageVideoClientLike;
  nowSeconds?: () => number;
  connectTimeoutMs?: number;
  disconnectTimeoutMs?: number;
}

function defaultCreateVideoClient(credentials: {
  applicationId: string;
  privateKey: string;
}): VonageVideoClientLike {
  const vonage = new Vonage({
    applicationId: credentials.applicationId,
    privateKey: credentials.privateKey,
  });
  return vonage.video as unknown as VonageVideoClientLike;
}

function validateVonageCredentials(config: ProviderConfig): {
  applicationId: string;
  privateKey: string;
} {
  if (!nonEmpty(config.vonageApplicationId)) {
    throw new ProviderError(
      'VONAGE_UNCONFIGURED',
      'Vonage room integration is not configured: missing vonageApplicationId'
    );
  }
  if (!nonEmpty(config.vonagePrivateKey)) {
    throw new ProviderError(
      'VONAGE_UNCONFIGURED',
      'Vonage room integration is not configured: missing vonagePrivateKey'
    );
  }
  const pemKey = normalizePemPrivateKey(config.vonagePrivateKey);
  if (!pemKey) {
    throw new ProviderError(
      'VONAGE_INVALID_KEY',
      'vonagePrivateKey must be an injected PEM private key string (file paths are rejected)'
    );
  }
  return {
    applicationId: config.vonageApplicationId.trim(),
    privateKey: pemKey,
  };
}

function mapRoleToVonageTokenRole(role: Role): 'publisher' | 'moderator' {
  switch (role) {
    case 'guest':
    case 'human':
      return 'publisher';
    case 'operator':
      return 'moderator';
    default: {
      const exhaustive: never = role;
      throw new ProviderError('VONAGE_INVALID_ROLE', `Unsupported participant role: ${String(exhaustive)}`);
    }
  }
}

/**
 * Creates a routed Vonage Video API session for browser audio room transport.
 *
 * Transport architecture note:
 * Original guest/human audio can travel over this Vonage room (via @opentok/client)
 * or local WebRTC peer connection, while raw microphone PCM16 frames stream over
 * the authenticated application WebSocket to server-side provider workers.
 * No public Vonage Audio Connector WebSocket callback is implemented or claimed.
 */
export async function createVonageRoom(
  config: ProviderConfig,
  deps?: VonageAdapterDeps
): Promise<{ sessionId: string }> {
  const credentials = validateVonageCredentials(config);
  const createClient = deps?.createVideoClient ?? defaultCreateVideoClient;

  try {
    const video = createClient(credentials);
    // Empty options defaults to routed media ('disabled' p2p.preference) and manual archive (no auto-recording)
    const session = await video.createSession({});
    if (!session || !nonEmpty(session.sessionId)) {
      throw new ProviderError(
        'VONAGE_ROOM_FAILED',
        'Vonage createSession returned an empty sessionId'
      );
    }
    return { sessionId: session.sessionId.trim() };
  } catch (err) {
    if (err instanceof ProviderError) {
      throw err;
    }
    throw new ProviderError(
      'VONAGE_ROOM_FAILED',
      sanitizeErrorMessage(err, config, 'Failed to create Vonage room session')
    );
  }
}

/**
 * Generates a short-lived participant client token scoped to `sessionId` and `role`.
 * Connection metadata carries only the role identifier (never secrets or private guidance).
 */
export async function createVonageToken(
  config: ProviderConfig,
  sessionId: string,
  role: Role,
  deps?: VonageAdapterDeps
): Promise<string> {
  const credentials = validateVonageCredentials(config);
  if (!nonEmpty(sessionId) || sessionId.trim().length > MAX_SESSION_ID_LENGTH) {
    throw new ProviderError(
      'VONAGE_INVALID_SESSION',
      'A valid non-empty Vonage sessionId is required'
    );
  }
  const vonageRole = mapRoleToVonageTokenRole(role);
  const createClient = deps?.createVideoClient ?? defaultCreateVideoClient;
  const nowSec = deps?.nowSeconds ? deps.nowSeconds() : Math.floor(Date.now() / 1000);

  try {
    const video = createClient(credentials);
    const token = video.generateClientToken(sessionId.trim(), {
      role: vonageRole,
      data: JSON.stringify({ role }),
      expireTime: nowSec + TOKEN_TTL_SECONDS,
    });
    if (!nonEmpty(token)) {
      throw new ProviderError(
        'VONAGE_TOKEN_FAILED',
        'Vonage generateClientToken returned an empty token'
      );
    }
    return token.trim();
  } catch (err) {
    if (err instanceof ProviderError) {
      throw err;
    }
    throw new ProviderError(
      'VONAGE_TOKEN_FAILED',
      sanitizeErrorMessage(err, config, 'Failed to generate Vonage client token')
    );
  }
}

function validatePublicWssUri(rawUri: string): string {
  if (!nonEmpty(rawUri)) {
    throw new ProviderError('VONAGE_INVALID_WS_URI', 'A public wss:// Audio Connector URI is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUri.trim());
  } catch {
    throw new ProviderError('VONAGE_INVALID_WS_URI', 'Vonage Audio Connector URI is malformed');
  }
  if (parsed.protocol !== 'wss:') {
    throw new ProviderError('VONAGE_INVALID_WS_URI', 'Vonage Audio Connector URI must use wss://');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ProviderError(
      'VONAGE_INVALID_WS_URI',
      'Vonage Audio Connector URI must not contain credentials, query parameters, or fragments'
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const isPrivateOrLoopback =
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('::ffff:') ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    /^127\.|^10\.|^0\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
  if (isPrivateOrLoopback) {
    throw new ProviderError(
      'VONAGE_INVALID_WS_URI',
      'Vonage Audio Connector URI must target a public host'
    );
  }
  return parsed.toString();
}

async function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: string,
  message: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError(code, message)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Initiates a bidirectional Vonage Video Audio Connector WebSocket stream for a routed Vonage
 * Audio Room (`video.connectToWebsocket`). Defaults to 24 kHz raw binary PCM16 so audio flows
 * directly between the Vonage room and Gradium ASR / Gradium TTS with zero sample-rate conversion.
 */
export async function connectVonageAudioStream(
  config: ProviderConfig,
  sessionId: string,
  options: VonageAudioStreamOptions,
  deps?: VonageAdapterDeps
): Promise<VonageAudioStreamResult> {
  const credentials = validateVonageCredentials(config);
  if (!nonEmpty(sessionId) || sessionId.trim().length > MAX_SESSION_ID_LENGTH) {
    throw new ProviderError(
      'VONAGE_INVALID_SESSION',
      'A valid non-empty Vonage sessionId is required'
    );
  }
  const safeUri = validatePublicWssUri(options.wsUri);
  const audioRate: VonageAudioConnectorRate = options.audioRate === 16000 ? 16000 : 24000;
  const createClient = deps?.createVideoClient ?? defaultCreateVideoClient;
  const nowSec = deps?.nowSeconds ? deps.nowSeconds() : Math.floor(Date.now() / 1000);
  const timeoutMs = deps?.connectTimeoutMs ?? AUDIO_CONNECTOR_TIMEOUT_MS;

  try {
    const video = createClient(credentials);
    if (typeof video.connectToWebsocket !== 'function') {
      throw new ProviderError(
        'VONAGE_AUDIO_CONNECTOR_UNSUPPORTED',
        'Vonage Video client does not expose connectToWebsocket'
      );
    }
    const cleanSessionId = sessionId.trim();
    const clientToken = video.generateClientToken(cleanSessionId, {
      role: 'publisher',
      data: JSON.stringify({
        role: 'audio-connector',
        pipeline: config.voicePipeline ?? 'gemini_live',
      }),
      expireTime: nowSec + TOKEN_TTL_SECONDS,
    });
    if (!nonEmpty(clientToken)) {
      throw new ProviderError(
        'VONAGE_TOKEN_FAILED',
        'Vonage generateClientToken returned an empty Audio Connector token'
      );
    }

    const res = await withBoundedTimeout(
      video.connectToWebsocket(cleanSessionId, clientToken.trim(), {
        uri: safeUri,
        audioRate,
        bidirectional: true,
        ...(options.streams && options.streams.length > 0 ? { streams: options.streams } : {}),
        ...(options.headers && Object.keys(options.headers).length > 0
          ? { headers: options.headers }
          : {}),
      }),
      timeoutMs,
      'VONAGE_AUDIO_CONNECTOR_TIMEOUT',
      'Timed out starting Vonage Video Audio Connector stream'
    );

    if (!res || !nonEmpty(res.id) || !nonEmpty(res.connectionId)) {
      throw new ProviderError(
        'VONAGE_AUDIO_CONNECTOR_FAILED',
        'Vonage connectToWebsocket returned an incomplete connection descriptor'
      );
    }
    return {
      id: res.id.trim(),
      connectionId: res.connectionId.trim(),
      audioRate,
      bidirectional: true,
    };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(
      'VONAGE_AUDIO_CONNECTOR_FAILED',
      sanitizeErrorMessage(err, config, 'Failed to connect Vonage Audio Connector stream')
    );
  }
}

/**
 * Cleanly disconnects an active Vonage Video Audio Connector WebSocket call (`video.disconnectWebsocket`).
 */
export async function disconnectVonageAudioStream(
  config: ProviderConfig,
  callId: string,
  deps?: VonageAdapterDeps
): Promise<void> {
  const credentials = validateVonageCredentials(config);
  if (!nonEmpty(callId) || callId.trim().length > MAX_CONNECTION_ID_LENGTH) {
    throw new ProviderError(
      'VONAGE_INVALID_CONNECTION',
      'A valid non-empty Vonage Audio Connector callId is required'
    );
  }
  const createClient = deps?.createVideoClient ?? defaultCreateVideoClient;
  const timeoutMs = deps?.disconnectTimeoutMs ?? AUDIO_DISCONNECT_TIMEOUT_MS;
  try {
    const video = createClient(credentials);
    if (typeof video.disconnectWebsocket !== 'function') {
      throw new ProviderError(
        'VONAGE_AUDIO_CONNECTOR_UNSUPPORTED',
        'Vonage Video client does not expose disconnectWebsocket'
      );
    }
    await withBoundedTimeout(
      video.disconnectWebsocket(callId.trim()),
      timeoutMs,
      'VONAGE_AUDIO_DISCONNECT_TIMEOUT',
      'Timed out disconnecting Vonage Audio Connector stream'
    );
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(
      'VONAGE_AUDIO_DISCONNECT_FAILED',
      sanitizeErrorMessage(err, config, 'Failed to disconnect Vonage Audio Connector stream')
    );
  }
}
