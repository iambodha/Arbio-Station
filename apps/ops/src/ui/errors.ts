import { ApiClientError } from '@arbio-station/api-client';
import type { T } from '../i18n/i18n';

/** Honest, short error text for any failure (API envelope, network, timeout). */
export function errorMessage(t: T, e: unknown): string {
  if (e instanceof ApiClientError) {
    switch (e.code) {
      case 'NETWORK':
        return t('error.network');
      case 'TIMEOUT':
        return t('error.timeout');
      case 'RATE_LIMITED':
        return t('error.rateLimited');
      case 'UNAUTHENTICATED':
        return t('error.unauthenticated');
      case 'NOT_FOUND':
        return t('error.notFound');
      case 'UPSTREAM_UNAVAILABLE':
        return t('error.upstream');
      default:
        if (e.status === 429) return t('error.rateLimited');
        if (e.status >= 500) return t('error.server', { status: e.status });
        return e.message || e.code;
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return t('common.error');
}
