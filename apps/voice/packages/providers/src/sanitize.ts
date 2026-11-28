import type { ProviderConfig } from '@arbio-station/voice-contracts';

const DEFAULT_GRADIUM_BASE = 'https://api.gradium.ai';
const MAX_SAFE_ERROR_LENGTH = 280;

const PEM_PRIVATE_KEY_PATTERN =
  /^-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]+-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----$/;

const INLINE_PEM_SCRUB_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi;

const GOOGLE_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{16,}\b/g;
const BEARER_HEADER_PATTERN = /\b(Bearer\s+)[^\s,;]+/gi;
const BASIC_HEADER_PATTERN = /\b(Basic\s+)[A-Za-z0-9+/=._-]+/gi;
const API_KEY_HEADER_PATTERN = /\b(x-api-key\s*[:=]\s*)[^\s,;"']+/gi;
const URL_QUERY_SECRET_PATTERN = /([?&](?:key|api_key|apiKey|token|secret|access_token)=)[^&\s#]+/gi;

export class ProviderError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

export function nonEmpty(value: string | undefined | null): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validates and normalizes an injected PEM private key string.
 * Rejects file paths so downstream SDKs (such as @vonage/auth, which calls
 * existsSync/readFileSync if given a path) can never read ambient disk files.
 */
export function normalizePemPrivateKey(raw: string | undefined | null): string | null {
  if (!nonEmpty(raw)) {
    return null;
  }
  const normalized = raw.replace(/\\n/g, '\n').trim();
  if (!PEM_PRIVATE_KEY_PATTERN.test(normalized)) {
    return null;
  }
  return normalized;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectKnownSecrets(config?: Partial<ProviderConfig>): string[] {
  if (!config) {
    return [];
  }
  const candidates = [
    config.googleApiKey,
    config.gradiumApiKey,
    config.vonagePrivateKey,
    config.qontextApiKey,
    config.tavilyApiKey,
    config.systemOneApiKey,
  ];
  const secrets = new Set<string>();
  for (const item of candidates) {
    if (!nonEmpty(item)) continue;
    const trimmed = item.trim();
    if (trimmed.length >= 4) {
      secrets.add(trimmed);
      secrets.add(encodeURIComponent(trimmed));
    }
    const normalizedNewlines = trimmed.replace(/\\n/g, '\n');
    for (const line of normalizedNewlines.split('\n')) {
      const cleanLine = line.trim();
      if (cleanLine.length >= 8 && !cleanLine.startsWith('-----')) {
        secrets.add(cleanLine);
      }
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

/**
 * Scrubs all configured secrets and common credential patterns from error messages.
 */
export function sanitizeErrorMessage(
  raw: unknown,
  config?: Partial<ProviderConfig>,
  fallback = 'Provider operation failed'
): string {
  let text = '';
  if (raw instanceof Error) {
    text = raw.message || fallback;
  } else if (typeof raw === 'string') {
    text = raw;
  } else if (raw && typeof raw === 'object' && 'message' in raw && typeof (raw as { message: unknown }).message === 'string') {
    text = (raw as { message: string }).message;
  } else {
    text = fallback;
  }

  text = text.replace(INLINE_PEM_SCRUB_PATTERN, '[REDACTED_PRIVATE_KEY]');

  for (const secret of collectKnownSecrets(config)) {
    text = text.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
  }

  text = text
    .replace(GOOGLE_KEY_PATTERN, '[REDACTED_API_KEY]')
    .replace(BEARER_HEADER_PATTERN, '$1[REDACTED]')
    .replace(BASIC_HEADER_PATTERN, '$1[REDACTED]')
    .replace(API_KEY_HEADER_PATTERN, '$1[REDACTED]')
    .replace(URL_QUERY_SECRET_PATTERN, '$1[REDACTED]')
    // Strip ASCII control characters
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) {
    return fallback;
  }
  if (text.length > MAX_SAFE_ERROR_LENGTH) {
    return `${text.slice(0, MAX_SAFE_ERROR_LENGTH - 1)}…`;
  }
  return text;
}

export function toSafeErrorPayload(
  err: unknown,
  config: Partial<ProviderConfig> | undefined,
  fallbackCode: string,
  fallbackMessage = 'Provider operation failed'
): { code: string; message: string } {
  const code =
    err instanceof ProviderError && nonEmpty(err.code)
      ? err.code
      : fallbackCode;
  return {
    code,
    message: sanitizeErrorMessage(err, config, fallbackMessage),
  };
}

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('::ffff:') ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('ff')
  ) {
    return true;
  }
  // Check IPv4 loopback, private, carrier-grade NAT, and link-local metadata ranges
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map(Number);
    const [a = 0, b = 0] = octets;
    if (octets.some((n) => n < 0 || n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export interface GradiumEndpoints {
  asrWsUrl: string;
  ttsWsUrl: string;
  s2sWsUrl: string;
  ttsHttpUrl: string;
}

/**
 * Validates and derives canonical Gradium ASR, TTS, and S2S endpoints from
 * ProviderConfig.gradiumUrl (defaulting to https://api.gradium.ai).
 * Enforces TLS (https/wss), forbids embedded credentials/query secrets and private hosts.
 */
export function resolveGradiumEndpoints(gradiumUrl?: string): GradiumEndpoints {
  const raw = nonEmpty(gradiumUrl) ? gradiumUrl.trim() : DEFAULT_GRADIUM_BASE;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ProviderError('INVALID_PROVIDER_URL', 'Configured Gradium URL is malformed');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') {
    throw new ProviderError(
      'INVALID_PROVIDER_URL',
      'Configured Gradium URL must use https: or wss:'
    );
  }

  if (parsed.username || parsed.password) {
    throw new ProviderError(
      'INVALID_PROVIDER_URL',
      'Configured Gradium URL must not include embedded credentials'
    );
  }

  if (parsed.search || parsed.hash) {
    throw new ProviderError(
      'INVALID_PROVIDER_URL',
      'Configured Gradium URL must not include query parameters or fragments'
    );
  }

  if (!parsed.hostname || isDisallowedHost(parsed.hostname)) {
    throw new ProviderError(
      'INVALID_PROVIDER_URL',
      'Configured Gradium URL host is not a permitted public endpoint'
    );
  }

  const hostWithPort = parsed.host;
  let basePath = parsed.pathname.replace(/\/+$/, '');
  if (basePath.endsWith('/asr') || basePath.endsWith('/tts') || basePath.endsWith('/s2s')) {
    basePath = basePath.slice(0, basePath.lastIndexOf('/'));
  } else if (basePath === '' || basePath === '/') {
    basePath = '/api/speech';
  } else if (basePath === '/api') {
    basePath = '/api/speech';
  }

  return {
    asrWsUrl: `wss://${hostWithPort}${basePath}/asr`,
    ttsWsUrl: `wss://${hostWithPort}${basePath}/tts`,
    s2sWsUrl: `wss://${hostWithPort}${basePath}/s2s`,
    ttsHttpUrl: `https://${hostWithPort}${basePath}/tts`,
  };
}
