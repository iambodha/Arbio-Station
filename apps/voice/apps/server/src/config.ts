import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ProviderConfig } from '@arbio-station/voice-contracts';
import type { ProviderPort } from '@arbio-station/core';

export interface ServerConfig {
  host: string;
  port: number;
  webOrigin: string;
  allowedOrigins: string[];
  allowedHosts: string[];
  dataDir: string;
  unitId: string;
  vonagePrivateKeyPath?: string;
  arbioDataDir?: string;
  ticketingApiUrl?: string;
  ticketingApiToken?: string;
  /** Opt-in 5-tool Gemini Live declaration; default false keeps lean 1-tool expressive voice. */
  voiceExtendedTools?: boolean;
}

/** Configuration errors carry only our own static messages (never values). */
export class ConfigError extends Error {}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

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

/** Reads only already-loaded environment values (Node --env-file); never opens dotenv files. */
export function loadServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const host = present(env.HOST) ?? '127.0.0.1';
  if (!LOOPBACK.has(host)) throw new ConfigError('HOST must be a loopback address for the local foundation build.');
  const port = Number(present(env.PORT) ?? '3001');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a valid TCP port.');
  const webOrigin = originOf(present(env.WEB_ORIGIN) ?? 'http://localhost:5173', 'WEB_ORIGIN');
  const publicBase = originOf(present(env.PUBLIC_BASE_URL) ?? `http://localhost:${port}`, 'PUBLIC_BASE_URL');
  const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${port}`, `http://127.0.0.1:${port}`];
  const allowedOrigins = [...new Set([webOrigin, publicBase, ...devOrigins])];
  const allowedHosts = [...new Set([...allowedOrigins.map(o => new URL(o).host), `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])];
  const unitId = present(env.ARBIO_STATION_UNIT_ID) ?? 'kastanienhof-3b';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(unitId)) throw new ConfigError('ARBIO_STATION_UNIT_ID has an invalid format.');
  const config: ServerConfig = {
    host, port, webOrigin, allowedOrigins, allowedHosts,
    dataDir: resolve(present(env.DATA_DIR) ?? '.data'), unitId
  };
  const keyPath = present(env.VONAGE_PRIVATE_KEY_PATH);
  if (keyPath) config.vonagePrivateKeyPath = resolve(keyPath);
  const arbioDataDir = present(env.ARBIO_DATA_DIR);
  if (arbioDataDir) config.arbioDataDir = resolve(arbioDataDir);
  const ticketingApiUrl = present(env.TICKETING_API_URL);
  if (ticketingApiUrl) config.ticketingApiUrl = httpUrlOf(ticketingApiUrl, 'TICKETING_API_URL');
  const ticketingApiToken = present(env.TICKETING_API_TOKEN);
  if (ticketingApiToken) config.ticketingApiToken = ticketingApiToken;
  const rawExtended = present(env.VOICE_EXTENDED_TOOLS)?.toLowerCase();
  if (rawExtended === 'true' || (rawExtended !== 'false' && Boolean(present(env.TAVILY_API_KEY)))) {
    config.voiceExtendedTools = true;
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
const SYSTEM_ONE_BACKENDS = ['auto', 'systemone-http', 'gemini-fast', 'deterministic'] as const;
const MODEL_NAME = /^[A-Za-z0-9._-]{1,80}$/;
const SYSTEM_ONE_MODEL_NAME = /^[A-Za-z0-9._:/-]{1,120}$/;
/** Prebuilt voice identifiers are short alphanumeric names (e.g. Puck); never paths or free text. */
const VOICE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** Plain decimal only (no exponent, hex, sign or whitespace tricks). */
const DECIMAL = /^\d{1,2}(\.\d{1,3})?$/;
const MAX_VOICE_TEMPERATURE = 2;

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

function systemOneBackend(value: string | undefined): ProviderConfig['systemOneBackend'] | undefined {
  const raw = present(value);
  if (raw === undefined) return undefined;
  const matched = SYSTEM_ONE_BACKENDS.find(candidate => candidate === raw);
  if (!matched) throw new ConfigError('SYSTEM_ONE_BACKEND must be auto, systemone-http, gemini-fast, or deterministic.');
  return matched;
}

function optionalModelName(value: string | undefined, name: string, pattern = MODEL_NAME): string | undefined {
  const raw = present(value);
  if (raw === undefined) return undefined;
  if (!pattern.test(raw)) throw new ConfigError(`${name} has an invalid format.`);
  return raw;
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
    publicBaseUrl: originOf(present(env.PUBLIC_BASE_URL) ?? `http://localhost:${config.port}`, 'PUBLIC_BASE_URL')
  };
  const decisionModel = optionalModelName(env.GEMINI_DECISION_MODEL, 'GEMINI_DECISION_MODEL');
  if (decisionModel) provider.decisionModel = decisionModel;
  const backend = systemOneBackend(env.SYSTEM_ONE_BACKEND);
  if (backend) provider.systemOneBackend = backend;
  const rawSystemOneUrl = present(env.SYSTEM_ONE_URL);
  if (rawSystemOneUrl) provider.systemOneUrl = httpUrlOf(rawSystemOneUrl, 'SYSTEM_ONE_URL');
  const systemOneModel = optionalModelName(env.SYSTEM_ONE_MODEL, 'SYSTEM_ONE_MODEL', SYSTEM_ONE_MODEL_NAME);
  if (systemOneModel) provider.systemOneModel = systemOneModel;
  const optional: [keyof ProviderConfig, string | undefined][] = [
    ['googleApiKey', present(env.GOOGLE_API_KEY)], ['gradiumApiKey', present(env.GRADIUM_API_KEY)],
    ['gradiumUrl', present(env.GRADIUM_API_URL)], ['vonageApplicationId', present(env.VONAGE_APPLICATION_ID)],
    ['vonagePrivateKey', vonagePrivateKey], ['qontextApiKey', present(env.QONTEXT_API_KEY)],
    ['qontextApiUrl', present(env.QONTEXT_API_URL)], ['tavilyApiKey', present(env.TAVILY_API_KEY)],
    ['systemOneApiKey', present(env.SYSTEM_ONE_API_KEY)]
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
