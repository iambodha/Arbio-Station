import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ProviderConfig } from '@arbio-station/voice-protocol';
import type { ProviderPort } from '@arbio-station/core';

export interface ServerConfig {
  host: string;
  port: number;
  /** The one browser origin (dev proxy or the production domain). */
  webOrigin: string;
  allowedOrigins: string[];
  allowedHosts: string[];
  dataDir: string;
  /** Persistent intake outbox (default `${DATA_DIR}/outbox`). */
  outboxDir: string;
  vonagePrivateKeyPath?: string;
  /** Arbio API base (server to server), e.g. http://127.0.0.1:8787. */
  arbioApiUrl?: string;
  /** HMAC secret for `/intake/*` (shared with the API). */
  intakeSecret?: string;
  /** Verifies staff join grants (shared with the API, ≥ 32 bytes). */
  grantSecret?: string;
}

/** Configuration errors carry only our own static messages (never values). */
export class ConfigError extends Error {}

function isBlockedOutboundHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'metadata.google.internal' || host.endsWith('.metadata.google.internal') || host === 'metadata') {
    return true;
  }
  if (host.startsWith('169.254.')) return true;
  if (host.startsWith('::ffff:169.254.') || /^::ffff:a9fe:[0-9a-f]{1,4}$/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
  return false;
}

function originOf(value: string, name: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new ConfigError(`${name} must be an absolute http(s) URL.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`${name} must be http(s).`);
  return url.origin;
}

function httpUrlOf(value: string, name: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new ConfigError(`${name} must be an absolute http(s) URL.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`${name} must be http(s).`);
  if (url.username || url.password) throw new ConfigError(`${name} must not include embedded credentials.`);
  if (url.search) throw new ConfigError(`${name} must not include a query string.`);
  if (url.hash) throw new ConfigError(`${name} must not include a URL fragment.`);
  if (isBlockedOutboundHost(url.hostname)) throw new ConfigError(`${name} must not target a link-local or metadata host.`);
  return url.toString().replace(/\/+$/, '');
}

const present = (value: string | undefined): string | undefined => (value && value.trim() ? value.trim() : undefined);

const HOST_NAME = /^(?:[A-Za-z0-9.-]{1,253}|\[?[0-9A-Fa-f:.]{2,45}\]?)$/;
/** Shared secrets must be long random strings (32+ bytes). */
const MIN_SECRET_BYTES = 32;

/**
 * Reads only already-loaded environment values (Node --env-file); never opens dotenv files.
 * In production (NODE_ENV=production) the Arbio API, the intake secret and the grant secret are
 * required: the voice server cannot run without its system of record.
 */
export function loadServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const host = present(env.HOST) ?? '127.0.0.1';
  if (!HOST_NAME.test(host)) throw new ConfigError('HOST has an invalid format.');
  const port = Number(present(env.PORT) ?? '3001');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a valid TCP port.');
  // One origin: browsers reach the voice server only through the proxy's /voice prefix.
  const webOrigin = originOf(present(env.WEB_ORIGIN) ?? 'http://localhost:4000', 'WEB_ORIGIN');
  const publicBase = originOf(present(env.PUBLIC_BASE_URL) ?? webOrigin, 'PUBLIC_BASE_URL');
  const allowedOrigins = [...new Set([webOrigin, publicBase])];
  // The proxy may forward the public Host or rewrite it to this server's own address.
  const allowedHosts = [...new Set([...allowedOrigins.map(o => new URL(o).host), `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])];
  const dataDir = resolve(present(env.DATA_DIR) ?? '.data');
  const config: ServerConfig = {
    host, port, webOrigin, allowedOrigins, allowedHosts, dataDir,
    outboxDir: resolve(present(env.OUTBOX_DIR) ?? `${dataDir}/outbox`)
  };
  const keyPath = present(env.VONAGE_PRIVATE_KEY_PATH);
  if (keyPath) config.vonagePrivateKeyPath = resolve(keyPath);
  const apiUrl = present(env.ARBIO_API_URL);
  if (apiUrl) config.arbioApiUrl = httpUrlOf(apiUrl, 'ARBIO_API_URL');
  const intakeSecret = present(env.INTAKE_WEBHOOK_SECRET);
  if (intakeSecret) config.intakeSecret = intakeSecret;
  if (Boolean(config.arbioApiUrl) !== Boolean(config.intakeSecret)) {
    throw new ConfigError('ARBIO_API_URL and INTAKE_WEBHOOK_SECRET must be set together.');
  }
  const grantSecret = present(env.VOICE_GRANT_SECRET);
  if (grantSecret) {
    if (Buffer.byteLength(grantSecret, 'utf8') < MIN_SECRET_BYTES) throw new ConfigError('VOICE_GRANT_SECRET must be at least 32 bytes.');
    config.grantSecret = grantSecret;
  }
  if (present(env.NODE_ENV) === 'production') {
    if (!config.arbioApiUrl || !config.intakeSecret) throw new ConfigError('ARBIO_API_URL and INTAKE_WEBHOOK_SECRET are required in production.');
    if (!config.grantSecret) throw new ConfigError('VOICE_GRANT_SECRET is required in production.');
    if (Buffer.byteLength(config.intakeSecret, 'utf8') < MIN_SECRET_BYTES) throw new ConfigError('INTAKE_WEBHOOK_SECRET must be at least 32 bytes in production.');
  }
  return config;
}

/**
 * Reads the optional Vonage private key from the operator-configured path. Bounded, never
 * logged, and returns undefined on any problem (the provider then reports unconfigured).
 */
export function readVonagePrivateKey(path: string | undefined): string | undefined {
  if (!path) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > 16 * 1024) return undefined;
    const buffer = Buffer.alloc(stat.size);
    readSync(fd, buffer, 0, stat.size, 0);
    const text = buffer.toString('utf8');
    return text.includes('PRIVATE KEY') ? text : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Human↔human interpretation is Gradium native speech-to-speech only (two concurrent directional
 * streams). There is no LLM translation engine and no opt-in for one. The shared contract still
 * carries a required `translationModel` string; it is fixed to this sentinel and never read from
 * the environment.
 */
export const GRADIUM_S2S_MODEL = 'gradium-s2s';
export const HUMAN_INTERPRETATION = 'Gradium native speech-to-speech';
/** Low-latency conversational default (Extended Thinking stays selectable). */
const DEFAULT_LIVE_MODEL = 'gemini-3.8-live';
const DEFAULT_SUPERVISOR_MODEL = 'gemini-3.5-flash';
/** Explicit, reproducible voice defaults matching the provider adapter's own defaults. */
const DEFAULT_VOICE_NAME = 'Puck';
const DEFAULT_VOICE_TEMPERATURE = 1;
/** Verified endpoints: regular Live on v1beta, Extended Thinking Live on v1alpha. */
const DEFAULT_LIVE_API_VERSION = 'v1beta';
const EXTENDED_THINKING_LIVE_API_VERSION = 'v1alpha';
const LIVE_API_VERSIONS = ['v1alpha', 'v1beta'] as const;
const MODEL_NAME = /^[A-Za-z0-9._-]{1,80}$/;
/** Prebuilt voice identifiers are short alphanumeric names (e.g. Puck); never paths or free text. */
const VOICE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** Plain decimal only (no exponent, hex, sign or whitespace tricks). */
const DECIMAL = /^\d{1,2}(\.\d{1,3})?$/;
const MAX_VOICE_TEMPERATURE = 2;
/** Gradium catalog voice ids. */
const VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function modelName(value: string | undefined, name: string, fallback: string): string {
  const model = present(value) ?? fallback;
  if (!MODEL_NAME.test(model)) throw new ConfigError(`${name} has an invalid format.`);
  return model;
}

export const isExtendedThinkingModel = (model: string): boolean => /extended-thinking/i.test(model);

/** Absent/blank → default; present but invalid → refuse to start (never silently substituted). */
function voiceName(value: string | undefined): string {
  const name = present(value) ?? DEFAULT_VOICE_NAME;
  if (!VOICE_NAME.test(name)) throw new ConfigError('GEMINI_VOICE_NAME has an invalid format.');
  return name;
}

function voiceTemperature(value: string | undefined): number {
  const raw = present(value);
  if (raw === undefined) return DEFAULT_VOICE_TEMPERATURE;
  const parsed = DECIMAL.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_VOICE_TEMPERATURE) {
    throw new ConfigError(`GEMINI_VOICE_TEMPERATURE must be a decimal number from 0 to ${MAX_VOICE_TEMPERATURE}.`);
  }
  return parsed;
}

/** Explicit version wins; otherwise derived from the selected Live model. */
function liveApiVersion(value: string | undefined, liveModel: string): NonNullable<ProviderConfig['liveApiVersion']> {
  const raw = present(value);
  if (raw === undefined) return isExtendedThinkingModel(liveModel) ? EXTENDED_THINKING_LIVE_API_VERSION : DEFAULT_LIVE_API_VERSION;
  const version = LIVE_API_VERSIONS.find(candidate => candidate === raw);
  if (!version) throw new ConfigError('GEMINI_LIVE_API_VERSION must be v1alpha or v1beta.');
  return version;
}

export function providerConfigFrom(env: NodeJS.ProcessEnv, config: ServerConfig, vonagePrivateKey: string | undefined): ProviderConfig {
  const liveModel = modelName(env.GEMINI_LIVE_MODEL, 'GEMINI_LIVE_MODEL', DEFAULT_LIVE_MODEL);
  const provider: ProviderConfig = {
    liveModel,
    supervisorModel: modelName(env.GEMINI_SUPERVISOR_MODEL, 'GEMINI_SUPERVISOR_MODEL', DEFAULT_SUPERVISOR_MODEL),
    translationModel: GRADIUM_S2S_MODEL,
    // Named, non-secret voice settings; always explicit so a run is reproducible.
    voiceName: voiceName(env.GEMINI_VOICE_NAME),
    voiceTemperature: voiceTemperature(env.GEMINI_VOICE_TEMPERATURE),
    liveApiVersion: liveApiVersion(env.GEMINI_LIVE_API_VERSION, liveModel),
    publicBaseUrl: originOf(present(env.PUBLIC_BASE_URL) ?? config.webOrigin, 'PUBLIC_BASE_URL')
  };
  const italianVoice = present(env.GRADIUM_VOICE_IT);
  if (italianVoice) {
    if (!VOICE_ID.test(italianVoice)) throw new ConfigError('GRADIUM_VOICE_IT has an invalid format.');
    provider.gradiumVoices = { it: italianVoice };
  }
  const optional: [keyof ProviderConfig, string | undefined][] = [
    ['googleApiKey', present(env.GOOGLE_API_KEY)], ['gradiumApiKey', present(env.GRADIUM_API_KEY)],
    ['gradiumUrl', present(env.GRADIUM_API_URL)], ['vonageApplicationId', present(env.VONAGE_APPLICATION_ID)],
    ['vonagePrivateKey', vonagePrivateKey], ['tavilyApiKey', present(env.TAVILY_API_KEY)]
  ];
  for (const [key, value] of optional) if (value) (provider as unknown as Record<string, string>)[key] = value;
  return provider;
}

/** Configuration presence only. A configured provider has not necessarily passed live validation. */
export function capabilitiesFrom(config: ProviderConfig): ProviderPort['capabilities'] {
  return {
    voice: Boolean(config.googleApiKey),
    supervisor: Boolean(config.googleApiKey),
    transcription: Boolean(config.gradiumApiKey),
    // Native Gradium S2S needs only the Gradium key; Google configuration never selects a translator.
    translation: Boolean(config.gradiumApiKey),
    vonage: Boolean(config.vonageApplicationId && config.vonagePrivateKey)
  };
}
