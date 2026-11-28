import { ContextRepositoryError } from '../errors.js';

export interface QontextAdapterConfig {
  apiKey?: string;
  apiUrl?: string;
}

export interface QontextIntegrationStatus {
  configured: boolean;
  state: 'unconfigured' | 'invalid-url' | 'unsupported-unverified-contract';
  detail: string;
}

function inspectUrl(apiUrl: string): boolean {
  try {
    const url = new URL(apiUrl);
    if (url.username.length > 0 || url.password.length > 0) return false;
    return url.protocol === 'https:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

/**
 * The BASE verifies Qontext's role and Markdown/retrieval direction, but this
 * workspace does not contain an exact request/response schema for its runtime
 * search API. We therefore expose an honest status instead of inventing an
 * endpoint. No network request is made by this adapter.
 */
export function getQontextIntegrationStatus(config: QontextAdapterConfig = {}): QontextIntegrationStatus {
  const hasKey = typeof config.apiKey === 'string' && config.apiKey.trim().length > 0;
  const hasUrl = typeof config.apiUrl === 'string' && config.apiUrl.trim().length > 0;
  if (!hasKey && !hasUrl) {
    return {
      configured: false,
      state: 'unconfigured',
      detail: 'Qontext is not configured; local reviewed fixtures/storage are the active repository backend.'
    };
  }
  if (hasUrl && !inspectUrl(config.apiUrl ?? '')) {
    return {
      configured: false,
      state: 'invalid-url',
      detail: 'Qontext URL fails basic safety validation; no request was attempted.'
    };
  }
  return {
    configured: false,
    state: 'unsupported-unverified-contract',
    detail: 'Qontext credentials/URL were supplied, but the exact runtime API contract is not verified in this workspace; integration is deliberately disabled.'
  };
}

export function assertQontextUnsupported(config: QontextAdapterConfig = {}): never {
  const status = getQontextIntegrationStatus(config);
  throw new ContextRepositoryError(
    status.state === 'unconfigured' ? 'QONTEXT_UNCONFIGURED' : 'QONTEXT_UNSUPPORTED',
    status.detail
  );
}

export async function searchQontext(config: QontextAdapterConfig, _query: string, _unitId: string): Promise<never> {
  assertQontextUnsupported(config);
}
