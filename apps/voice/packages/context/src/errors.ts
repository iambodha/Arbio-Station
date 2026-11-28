export type ContextErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_UNIT_ID'
  | 'STORE_UNAVAILABLE'
  | 'STORE_CORRUPT'
  | 'STORE_LIMIT_EXCEEDED'
  | 'PATH_ESCAPE'
  | 'DOCUMENT_NOT_FOUND'
  | 'FIXTURE_INVALID'
  | 'FIXTURES_UNAVAILABLE'
  | 'PDF_TOO_LARGE'
  | 'PDF_TOO_MANY_PAGES'
  | 'PDF_MALFORMED'
  | 'PDF_PASSWORD_PROTECTED'
  | 'PDF_TEXT_TOO_LARGE'
  | 'OCR_REQUIRED'
  | 'WEB_QUERY_PRIVATE'
  | 'WEB_ADAPTER_UNCONFIGURED'
  | 'WEB_ADAPTER_UNSUPPORTED'
  | 'WEB_ADAPTER_HTTP_ERROR'
  | 'WEB_ADAPTER_INVALID_RESPONSE'
  | 'WEB_ADAPTER_TIMEOUT'
  | 'WEB_ADAPTER_NETWORK_ERROR'
  | 'QONTEXT_UNCONFIGURED'
  | 'QONTEXT_UNSUPPORTED';

export class ContextRepositoryError extends Error {
  readonly code: ContextErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: ContextErrorCode, message: string, details?: Readonly<Record<string, unknown>>, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ContextRepositoryError';
    this.code = code;
    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }
}

export function isContextRepositoryError(error: unknown): error is ContextRepositoryError {
  return error instanceof ContextRepositoryError;
}
