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
}

export interface VonageAdapterDeps {
  createVideoClient?: (credentials: {
    applicationId: string;
    privateKey: string;
  }) => VonageVideoClientLike;
  nowSeconds?: () => number;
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
